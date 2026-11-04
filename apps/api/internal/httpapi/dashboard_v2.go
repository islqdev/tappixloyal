package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func dashboardRange(value string, now time.Time) (time.Time, time.Time, string) {
	period, label := dashboardSummaryRange(value, now)
	return period.Start, period.End, label
}

func dashboardSummaryRange(value string, now time.Time) (analyticsDateRange, string) {
	key := "month"
	label := "30 дней"
	switch value {
	case "today":
		key = "today"
		label = "Сегодня"
	case "7d":
		key = "week"
		label = "7 дней"
	case "month":
		key = "this_month"
		label = "Этот месяц"
	}
	period, _ := resolveSummaryRange(now, now.Location(), key, "", "")
	return period, label
}

const dashboardValidVisitsSQL = `SELECT v.* FROM visits v
 JOIN customers c ON c.id=v.customer_id AND c.company_id=v.company_id
 JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
 WHERE v.company_id=$1 AND v.reversed_at IS NULL AND v.created_at<=$5`

func (a *api) dashboardV2(w http.ResponseWriter, r *http.Request) {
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
	var zone string
	var asOf time.Time
	err = tx.QueryRow(r.Context(), `SELECT timezone,transaction_timestamp() FROM companies WHERE id=$1 AND deleted_at IS NULL`, tenant).Scan(&zone, &asOf)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 403, "TENANT_REQUIRED", "Выберите компанию")
		return
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить обзор")
		return
	}
	loc, err := time.LoadLocation(zone)
	if err != nil || zone == "" || zone == "Local" {
		fail(w, 500, "INVALID_COMPANY_TIMEZONE", "Неверный часовой пояс компании")
		return
	}
	period, label := dashboardSummaryRange(r.URL.Query().Get("period"), asOf.In(loc))
	start, end := period.Start, period.End

	type metrics struct{ visits, customers, returning, rewards int }
	read := func(from, to time.Time) (metrics, error) {
		var result metrics
		err := tx.QueryRow(r.Context(), `WITH valid_visits AS NOT MATERIALIZED (`+dashboardValidVisitsSQL+`) SELECT
			(SELECT count(*) FROM valid_visits v WHERE v.created_at >= $2 AND v.created_at < $3 AND ($4='' OR v.branch_id=nullif($4,'')::uuid)),
			(SELECT count(*) FROM customers c WHERE c.company_id=$1 AND c.deleted_at IS NULL AND c.created_at >= $2 AND c.created_at < $3),
			(SELECT count(DISTINCT v.customer_id) FROM valid_visits v WHERE v.created_at >= $2 AND v.created_at < $3 AND ($4='' OR v.branch_id=nullif($4,'')::uuid) AND EXISTS(SELECT 1 FROM valid_visits old WHERE old.customer_id=v.customer_id AND old.created_at < $2)),
			(SELECT count(*) FROM customer_rewards cr WHERE cr.company_id=$1 AND cr.issued_at >= $2 AND cr.issued_at < $3 AND cr.status IN('available','reserved','redeemed'))`, tenant, from, to, branch, asOf).Scan(&result.visits, &result.customers, &result.returning, &result.rewards)
		return result, err
	}
	current, err := read(start, end)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить обзор")
		return
	}
	previous, err := read(period.PreviousStart, period.PreviousEnd)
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
		SELECT d::date AS day FROM generate_series(($2::timestamptz AT TIME ZONE $6)::date::timestamp,(($3::timestamptz AT TIME ZONE $6)::date - 1)::timestamp,interval '1 day') d
	), valid_visits AS NOT MATERIALIZED (`+dashboardValidVisitsSQL+`), visit_days AS (
		SELECT (v.created_at AT TIME ZONE $6)::date AS day, count(*) AS visits,
			count(DISTINCT v.customer_id) FILTER (WHERE EXISTS(
				SELECT 1 FROM valid_visits old WHERE old.customer_id=v.customer_id AND old.created_at < $2
			)) AS returning
		FROM valid_visits v
		WHERE v.created_at >= $2 AND v.created_at < $3 AND ($4='' OR v.branch_id=nullif($4,'')::uuid)
		GROUP BY 1
	), customer_days AS (
		SELECT (created_at AT TIME ZONE $6)::date AS day, count(*) AS customers FROM customers
		WHERE company_id=$1 AND deleted_at IS NULL AND created_at >= $2 AND created_at < $3
		GROUP BY 1
	), reward_days AS (
		SELECT (issued_at AT TIME ZONE $6)::date AS day, count(*) AS rewards FROM customer_rewards
		WHERE company_id=$1 AND issued_at >= $2 AND issued_at < $3 AND status IN('available','reserved','redeemed')
		GROUP BY 1
	)
	SELECT days.day, coalesce(visit_days.visits,0), coalesce(customer_days.customers,0), coalesce(visit_days.returning,0), coalesce(reward_days.rewards,0)
	FROM days
	LEFT JOIN visit_days ON visit_days.day=days.day
	LEFT JOIN customer_days ON customer_days.day=days.day
	LEFT JOIN reward_days ON reward_days.day=days.day
		ORDER BY days.day`, tenant, start, end, branch, asOf, zone)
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
		localDay := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, loc)
		trend = append(trend, map[string]any{"date": localDay, "value": visits, "visits": visits, "customers": customers, "returning": returning, "rewards": rewards})
	}
	if err := rows.Err(); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить график посещений")
		return
	}
	var branches, employees, devices int
	var programConfigured, testCustomer bool
	var loyaltyMode string
	err = tx.QueryRow(r.Context(), `SELECT
		(SELECT count(*) FROM branches WHERE company_id=$1 AND deleted_at IS NULL),
		(SELECT count(*) FROM users WHERE company_id=$1 AND role IN('company_owner','employee') AND deleted_at IS NULL),
		(SELECT count(*) FROM devices WHERE company_id=$1 AND is_active),
		`+loyaltyProgramReadySQL+`,coalesce(cs.branding->'guestPortal'->>'loyaltyMode',''),
		EXISTS(SELECT 1 FROM visits v JOIN customers g ON g.id=v.customer_id AND g.company_id=v.company_id
		JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
		WHERE v.company_id=$1 AND v.reversed_at IS NULL AND v.created_at<=$2)
		FROM (SELECT $1::uuid AS id) c LEFT JOIN company_settings cs ON cs.company_id=c.id`, tenant, asOf).Scan(&branches, &employees, &devices, &programConfigured, &loyaltyMode, &testCustomer)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить состояние программы")
		return
	}
	rewardRequired := loyaltyMode == "stamps"
	rewardConfigured := !rewardRequired || programConfigured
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
	today, tomorrow, _ := dashboardRange("today", asOf.In(loc))
	err = tx.QueryRow(r.Context(), `SELECT
		(SELECT coalesce(sum(points_added),0) FROM visits WHERE company_id=$1 AND created_at >= $2 AND created_at < $3 AND created_at <= $4 AND reversed_at IS NULL),
		(SELECT coalesce(sum(amount),0) FROM bonus_ledger WHERE company_id=$1 AND operation='debit' AND created_at >= $2 AND created_at < $3 AND created_at <= $4),
		(SELECT coalesce(sum(scans_count),0) FROM devices WHERE company_id=$1)`, tenant, today, tomorrow, asOf).Scan(&bonusIssued, &bonusRedeemed, &scans)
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
		"period":   map[string]any{"label": label, "from": start, "to": end, "timezone": zone, "fromDate": start.Format(time.DateOnly), "toDate": end.AddDate(0, 0, -1).Format(time.DateOnly)},
		"metrics":  map[string]any{"visits": current.visits, "customers": current.customers, "returning": current.returning, "rewards": current.rewards},
		"previous": map[string]any{"visits": previous.visits, "customers": previous.customers, "returning": previous.returning, "rewards": previous.rewards},
		"loyalty":  map[string]any{"repeatRate": repeatRate, "redemptionRate": redemptionRate, "closeToReward": closeToReward, "averageVisits": averageVisits},
		"trend":    trend, "customers": totalCustomers, "visitsToday": current.visits, "repeatCustomers": repeatCustomers, "rewardsIssued": issued,
		"bonusIssued": bonusIssued, "bonusRedeemed": bonusRedeemed, "nfcConversion": conversion, "latestCustomers": latestCustomers, "latestVisits": latestVisits,
		"onboarding": map[string]any{"program": programConfigured, "reward": rewardConfigured, "rewardRequired": rewardRequired, "loyaltyMode": loyaltyMode, "device": devices > 0, "testCustomer": testCustomer, "launched": launched},
	}})
}
