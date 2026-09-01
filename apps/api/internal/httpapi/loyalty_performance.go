package httpapi

import (
	"math"
	"net/http"
	"strings"
)

// Метрики эффективности программы лояльности для экрана настроек.
//
// Экран настроек отвечает на вопрос «какую программу включить», и до этого
// эндпоинта отвечать на него было нечем: /analytics/outcomes считает результат
// автоматизаций и рекомендаций, а не саму программу. Здесь ровно четыре
// величины, которые сравнивают участников программы с остальными гостями, и
// ряд по дням для спарклайна.
//
// Участник программы — чек с customer_id. Анонимный чек его не имеет, поэтому
// разделение по этому полю и есть сравнение «с лояльностью против без неё»;
// никакого отдельного признака в sales_transactions для этого не требуется.

type loyaltyTrendPoint struct {
	Date    string  `json:"date"`
	Revenue float64 `json:"revenue"`
	Visits  int     `json:"visits"`
}

type loyaltyMetric struct {
	Value    float64 `json:"value"`
	Previous float64 `json:"previous"`
	// Change — рост в процентах к предыдущему периоду той же длины. nil, когда
	// предыдущий период пуст: деление на ноль дало бы «+∞%», а «+100%» соврало бы
	// про базу, которой не было.
	Change *float64 `json:"change"`
}

type loyaltyPerformance struct {
	Days           int                 `json:"days"`
	Revenue        loyaltyMetric       `json:"revenue"`
	RetentionRate  loyaltyMetric       `json:"retentionRate"`
	ActiveMembers  loyaltyMetric       `json:"activeMembers"`
	MemberCheck    float64             `json:"memberCheck"`
	GuestCheck     float64             `json:"guestCheck"`
	CheckUplift    *float64            `json:"checkUplift"`
	MemberReceipts int                 `json:"memberReceipts"`
	GuestReceipts  int                 `json:"guestReceipts"`
	Trend          []loyaltyTrendPoint `json:"trend"`
	HasData        bool                `json:"hasData"`
}

// percentChange сравнивает период с предыдущим. Возвращает nil там, где база нулевая:
// вызывающая сторона показывает «нет базы для сравнения» вместо процента.
func percentChange(current, previous float64) *float64 {
	if previous <= 0 {
		return nil
	}
	value := (current - previous) / previous * 100
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return nil
	}
	rounded := math.Round(value*10) / 10
	return &rounded
}

func (a *api) loyaltyPerformance(w http.ResponseWriter, r *http.Request) {
	days := normalizedOutcomeDays(r.URL.Query().Get("days"))
	branch := strings.TrimSpace(r.URL.Query().Get("branchId"))
	if len(branch) != 36 || strings.Count(branch, "-") != 4 {
		branch = ""
	}
	tenant := companyID(r)

	// Выручка, средние чеки и количество чеков — один проход по таблице.
	// FILTER разделяет участников и анонимных гостей, не читая её дважды.
	var memberRevenue, previousMemberRevenue, memberCheck, guestCheck float64
	var memberReceipts, guestReceipts int
	err := a.db.QueryRow(r.Context(), `SELECT
		coalesce(sum(net_amount) FILTER(WHERE customer_id IS NOT NULL AND occurred_at>=now()-make_interval(days=>$2)),0),
		coalesce(sum(net_amount) FILTER(WHERE customer_id IS NOT NULL AND occurred_at>=now()-make_interval(days=>$2*2) AND occurred_at<now()-make_interval(days=>$2)),0),
		coalesce(avg(net_amount) FILTER(WHERE customer_id IS NOT NULL AND occurred_at>=now()-make_interval(days=>$2)),0),
		coalesce(avg(net_amount) FILTER(WHERE customer_id IS NULL AND occurred_at>=now()-make_interval(days=>$2)),0),
		count(*) FILTER(WHERE customer_id IS NOT NULL AND occurred_at>=now()-make_interval(days=>$2)),
		count(*) FILTER(WHERE customer_id IS NULL AND occurred_at>=now()-make_interval(days=>$2))
	FROM sales_transactions
	WHERE company_id=$1 AND status='completed' AND NOT sandbox
		AND occurred_at>=now()-make_interval(days=>$2*2)
		AND ($3='' OR branch_id=nullif($3,'')::uuid)`, tenant, days, branch).
		Scan(&memberRevenue, &previousMemberRevenue, &memberCheck, &guestCheck, &memberReceipts, &guestReceipts)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось рассчитать выручку программы")
		return
	}

	// Удержание: доля участников с двумя и более чеками за период. Считается по
	// самим чекам, а не по customer_events, чтобы величина совпадала с выручкой
	// выше — события пишутся отдельным путём и могут отставать.
	var activeMembers, repeatMembers, previousActive, previousRepeat int
	err = a.db.QueryRow(r.Context(), `WITH current AS (
		SELECT customer_id,count(*) receipts FROM sales_transactions
		WHERE company_id=$1 AND customer_id IS NOT NULL AND status='completed' AND NOT sandbox
			AND occurred_at>=now()-make_interval(days=>$2)
			AND ($3='' OR branch_id=nullif($3,'')::uuid)
		GROUP BY customer_id
	), previous AS (
		SELECT customer_id,count(*) receipts FROM sales_transactions
		WHERE company_id=$1 AND customer_id IS NOT NULL AND status='completed' AND NOT sandbox
			AND occurred_at>=now()-make_interval(days=>$2*2) AND occurred_at<now()-make_interval(days=>$2)
			AND ($3='' OR branch_id=nullif($3,'')::uuid)
		GROUP BY customer_id
	) SELECT
		(SELECT count(*) FROM current),
		(SELECT count(*) FROM current WHERE receipts>=2),
		(SELECT count(*) FROM previous),
		(SELECT count(*) FROM previous WHERE receipts>=2)`, tenant, days, branch).
		Scan(&activeMembers, &repeatMembers, &previousActive, &previousRepeat)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось рассчитать удержание")
		return
	}

	// Ряд по дням. generate_series даёт непрерывную ось: без него дни без чеков
	// просто отсутствовали бы, и спарклайн рисовал бы разрыв как падение.
	rows, err := a.db.Query(r.Context(), `SELECT to_char(d.day,'YYYY-MM-DD'),
		coalesce(sum(t.net_amount),0),count(t.id)
	FROM generate_series(date_trunc('day',now())-make_interval(days=>$2-1),date_trunc('day',now()),interval '1 day') d(day)
	LEFT JOIN sales_transactions t ON t.company_id=$1 AND t.customer_id IS NOT NULL
		AND t.status='completed' AND NOT t.sandbox
		AND t.occurred_at>=d.day AND t.occurred_at<d.day+interval '1 day'
		AND ($3='' OR t.branch_id=nullif($3,'')::uuid)
	GROUP BY d.day ORDER BY d.day`, tenant, days, branch)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось построить динамику")
		return
	}
	defer rows.Close()
	trend := make([]loyaltyTrendPoint, 0, days)
	for rows.Next() {
		var point loyaltyTrendPoint
		if err := rows.Scan(&point.Date, &point.Revenue, &point.Visits); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось построить динамику")
			return
		}
		trend = append(trend, point)
	}
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось построить динамику")
		return
	}

	retention, previousRetention := 0.0, 0.0
	if activeMembers > 0 {
		retention = math.Round(float64(repeatMembers)/float64(activeMembers)*1000) / 10
	}
	if previousActive > 0 {
		previousRetention = math.Round(float64(previousRepeat)/float64(previousActive)*1000) / 10
	}
	var uplift *float64
	if guestCheck > 0 {
		uplift = percentChange(memberCheck, guestCheck)
	}

	write(w, 200, envelope{Success: true, Data: loyaltyPerformance{
		Days:           days,
		Revenue:        loyaltyMetric{Value: math.Round(memberRevenue*100) / 100, Previous: math.Round(previousMemberRevenue*100) / 100, Change: percentChange(memberRevenue, previousMemberRevenue)},
		RetentionRate:  loyaltyMetric{Value: retention, Previous: previousRetention, Change: percentChange(retention, previousRetention)},
		ActiveMembers:  loyaltyMetric{Value: float64(activeMembers), Previous: float64(previousActive), Change: percentChange(float64(activeMembers), float64(previousActive))},
		MemberCheck:    math.Round(memberCheck*100) / 100,
		GuestCheck:     math.Round(guestCheck*100) / 100,
		CheckUplift:    uplift,
		MemberReceipts: memberReceipts,
		GuestReceipts:  guestReceipts,
		Trend:          trend,
		// Пустой компании честнее показать приглашение начать, чем сетку нулей,
		// которая выглядит как сломанная аналитика.
		HasData: memberReceipts > 0 || guestReceipts > 0,
	}})
}
