package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func dashboardRange(value string, now time.Time) (time.Time, time.Time, string) {
	// Метрики и дневной ряд используют один календарный полуинтервал
	// [start, end). Раньше KPI заканчивался точным now, а trend расширял обе
	// границы до целых дней; поэтому сумма столбцов могла не совпадать с KPI.
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	end := today.AddDate(0, 0, 1)
	start := today.AddDate(0, 0, -29)
	label := "30 дней"
	switch value {
	case "today":
		start = today
		label = "Сегодня"
	case "7d":
		start = today.AddDate(0, 0, -6)
		label = "7 дней"
	case "month":
		start = time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
		label = "Этот месяц"
	}
	return start, end, label
}

func (a *api) dashboardV2(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	start, end, label := dashboardRange(r.URL.Query().Get("period"), now)
	duration := end.Sub(start)
	previousStart, previousEnd := start.Add(-duration), start
	branch := strings.TrimSpace(r.URL.Query().Get("branch"))
	if branch != "" && !queryUUID.MatchString(branch) {
		fail(w, 422, "INVALID_BRANCH", "Некорректный идентификатор филиала")
		return
	}
	tenant := companyID(r)
	// Keep the KPI and daily series on the same snapshot during concurrent visits.
	tx, err := a.db.BeginTx(r.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить обзор")
		return
	}
	defer tx.Rollback(r.Context())

	type metrics struct{ visits, customers, returning, rewards int }
	read := func(from, to time.Time) (metrics, error) {
		var result metrics
		err := tx.QueryRow(r.Context(), `SELECT
			(SELECT count(*) FROM visits v WHERE v.company_id=$1 AND v.created_at >= $2 AND v.created_at < $3 AND v.reversed_at IS NULL AND ($4='' OR v.branch_id=nullif($4,'')::uuid)),
			(SELECT count(*) FROM customers c WHERE c.company_id=$1 AND c.deleted_at IS NULL AND c.created_at >= $2 AND c.created_at < $3),
			(SELECT count(DISTINCT v.customer_id) FROM visits v WHERE v.company_id=$1 AND v.created_at >= $2 AND v.created_at < $3 AND v.reversed_at IS NULL AND ($4='' OR v.branch_id=nullif($4,'')::uuid) AND EXISTS(SELECT 1 FROM visits old WHERE old.company_id=v.company_id AND old.customer_id=v.customer_id AND old.created_at < $2 AND old.reversed_at IS NULL)),
			(SELECT count(*) FROM customer_rewards cr WHERE cr.company_id=$1 AND cr.issued_at >= $2 AND cr.issued_at < $3 AND cr.status IN('available','reserved','redeemed'))`, tenant, from, to, branch).Scan(&result.visits, &result.customers, &result.returning, &result.rewards)
		return result, err
	}
	current, err := read(start, end)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить обзор")
		return
	}
	previous, err := read(previousStart, previousEnd)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить сравнение")
		return
	}

	var totalCustomers, repeatCustomers, redeemed, issued, closeToReward int
	var averageVisits float64
	err = tx.QueryRow(r.Context(), `SELECT
		(SELECT count(*) FROM customers WHERE company_id=$1 AND deleted_at IS NULL),
		(SELECT count(*) FROM customers WHERE company_id=$1 AND deleted_at IS NULL AND total_visits>=2),
		(SELECT count(*) FROM customer_rewards WHERE company_id=$1 AND status='redeemed'),
		(SELECT count(*) FROM customer_rewards WHERE company_id=$1 AND status IN('available','reserved','redeemed')),
		(SELECT count(*) FROM customers c CROSS JOIN LATERAL (SELECT coalesce((actions->>'visits')::int,5) target FROM loyalty_rules WHERE company_id=c.company_id AND event_type='visit_milestone' AND is_active ORDER BY priority LIMIT 1) rule WHERE c.company_id=$1 AND c.deleted_at IS NULL AND rule.target>1 AND c.total_visits % rule.target=rule.target-1),
		(SELECT coalesce(avg(total_visits),0) FROM customers WHERE company_id=$1 AND deleted_at IS NULL)`, tenant).Scan(&totalCustomers, &repeatCustomers, &redeemed, &issued, &closeToReward, &averageVisits)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось рассчитать лояльность")
		return
	}

	// Ряд по дням. Раньше здесь считались только посещения, и на обзоре все
	// четыре KPI пришлось бы рисовать одной кривой — спарклайн под «Наградами»
	// показывал бы визиты. Поэтому каждая метрика получает собственный ряд, и
	// определения совпадают с блоком read() выше: «возвращаются» — это гости с
	// визитом до начала периода, награды считаются в тех же статусах.
	//
	trend := []map[string]any{}
	rows, err := tx.Query(r.Context(), `WITH days AS (
		SELECT d::date AS day FROM generate_series($2::timestamptz::date,($3::timestamptz - interval '1 microsecond')::date,interval '1 day') d
	), visit_days AS (
		SELECT v.created_at::date AS day, count(*) AS visits,
			count(DISTINCT v.customer_id) FILTER (WHERE EXISTS(
				SELECT 1 FROM visits old WHERE old.company_id=v.company_id AND old.customer_id=v.customer_id AND old.created_at < $2 AND old.reversed_at IS NULL
			)) AS returning
		FROM visits v
		WHERE v.company_id=$1 AND v.created_at >= $2 AND v.created_at < $3 AND v.reversed_at IS NULL AND ($4='' OR v.branch_id=nullif($4,'')::uuid)
		GROUP BY 1
	), customer_days AS (
		SELECT created_at::date AS day, count(*) AS customers FROM customers
		WHERE company_id=$1 AND deleted_at IS NULL AND created_at >= $2 AND created_at < $3
		GROUP BY 1
	), reward_days AS (
		SELECT issued_at::date AS day, count(*) AS rewards FROM customer_rewards
		WHERE company_id=$1 AND issued_at >= $2 AND issued_at < $3 AND status IN('available','reserved','redeemed')
		GROUP BY 1
	)
	SELECT days.day, coalesce(visit_days.visits,0), coalesce(customer_days.customers,0), coalesce(visit_days.returning,0), coalesce(reward_days.rewards,0)
	FROM days
	LEFT JOIN visit_days ON visit_days.day=days.day
	LEFT JOIN customer_days ON customer_days.day=days.day
	LEFT JOIN reward_days ON reward_days.day=days.day
	ORDER BY days.day`, tenant, start, end, branch)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить график посещений")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var day time.Time
		var visits, customers, returning, rewards int
		if err := rows.Scan(&day, &visits, &customers, &returning, &rewards); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось прочитать график посещений")
			return
		}
		// value остаётся ради совместимости: до этой правки ряд состоял
		// только из него, и он же означал посещения.
		trend = append(trend, map[string]any{"date": day, "value": visits, "visits": visits, "customers": customers, "returning": returning, "rewards": rewards})
	}
	if err := rows.Err(); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить график посещений")
		return
	}
	var branches, employees, devices int
	var programConfigured, rewardConfigured, testCustomer bool
	err = tx.QueryRow(r.Context(), `SELECT (SELECT count(*) FROM branches WHERE company_id=$1 AND deleted_at IS NULL),(SELECT count(*) FROM users WHERE company_id=$1 AND role IN('company_owner','employee') AND deleted_at IS NULL),(SELECT count(*) FROM devices WHERE company_id=$1),EXISTS(SELECT 1 FROM company_settings WHERE company_id=$1 AND loyalty_reward_rule_id IS NOT NULL),EXISTS(SELECT 1 FROM reward_definitions WHERE company_id=$1 AND is_active AND deleted_at IS NULL),EXISTS(SELECT 1 FROM visits WHERE company_id=$1 AND reversed_at IS NULL)`, tenant).Scan(&branches, &employees, &devices, &programConfigured, &rewardConfigured, &testCustomer)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить состояние программы")
		return
	}
	launched := programConfigured && rewardConfigured && devices > 0 && testCustomer
	latestCustomers := []map[string]any{}
	customerRows, customerErr := tx.Query(r.Context(), `SELECT id,first_name,last_name,phone,total_points,created_at FROM customers WHERE company_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 5`, tenant)
	if customerErr != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить последних клиентов")
		return
	}
	defer customerRows.Close()
	for customerRows.Next() {
		var id, first, last, phone string
		var points int
		var created time.Time
		if err := customerRows.Scan(&id, &first, &last, &phone, &points, &created); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось прочитать последних клиентов")
			return
		}
		latestCustomers = append(latestCustomers, map[string]any{"id": id, "name": strings.TrimSpace(first + " " + last), "phone": phone, "points": points, "createdAt": created})
	}
	if err := customerRows.Err(); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить последних клиентов")
		return
	}
	latestVisits := []map[string]any{}
	visitRows, visitErr := tx.Query(r.Context(), `SELECT v.id,c.first_name,c.last_name,b.name,v.points_added,v.created_at FROM visits v JOIN customers c ON c.id=v.customer_id JOIN branches b ON b.id=v.branch_id WHERE v.company_id=$1 ORDER BY v.created_at DESC LIMIT 5`, tenant)
	if visitErr != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить последние посещения")
		return
	}
	defer visitRows.Close()
	for visitRows.Next() {
		var id, first, last, branchName string
		var points int
		var created time.Time
		if err := visitRows.Scan(&id, &first, &last, &branchName, &points, &created); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось прочитать последние посещения")
			return
		}
		latestVisits = append(latestVisits, map[string]any{"id": id, "customer": strings.TrimSpace(first + " " + last), "branch": branchName, "points": points, "createdAt": created})
	}
	if err := visitRows.Err(); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить последние посещения")
		return
	}
	var bonusIssued, bonusRedeemed, scans int
	err = tx.QueryRow(r.Context(), `SELECT
		(SELECT coalesce(sum(points_added),0) FROM visits WHERE company_id=$1 AND created_at::date=current_date AND reversed_at IS NULL),
		(SELECT coalesce(sum(amount),0) FROM bonus_ledger WHERE company_id=$1 AND operation='debit' AND created_at::date=current_date),
		(SELECT coalesce(sum(scans_count),0) FROM devices WHERE company_id=$1)`, tenant).Scan(&bonusIssued, &bonusRedeemed, &scans)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить бонусы и сканирования")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить обзор")
		return
	}
	conversion := 0.0
	if scans > 0 {
		conversion = float64(totalCustomers) / float64(scans) * 100
	}

	repeatRate, redemptionRate := 0.0, 0.0
	if totalCustomers > 0 {
		repeatRate = float64(repeatCustomers) * 100 / float64(totalCustomers)
	}
	if issued > 0 {
		redemptionRate = float64(redeemed) * 100 / float64(issued)
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{
		"period":   map[string]any{"label": label, "from": start, "to": end},
		"metrics":  map[string]any{"visits": current.visits, "customers": current.customers, "returning": current.returning, "rewards": current.rewards},
		"previous": map[string]any{"visits": previous.visits, "customers": previous.customers, "returning": previous.returning, "rewards": previous.rewards},
		"loyalty":  map[string]any{"repeatRate": repeatRate, "redemptionRate": redemptionRate, "closeToReward": closeToReward, "averageVisits": averageVisits},
		"trend":    trend, "customers": totalCustomers, "visitsToday": current.visits, "repeatCustomers": repeatCustomers, "rewardsIssued": issued,
		"bonusIssued": bonusIssued, "bonusRedeemed": bonusRedeemed, "nfcConversion": conversion, "latestCustomers": latestCustomers, "latestVisits": latestVisits,
		"onboarding": map[string]bool{"program": programConfigured, "reward": rewardConfigured, "device": devices > 0, "testCustomer": testCustomer, "launched": launched},
	}})
}
