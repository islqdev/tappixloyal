package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// Rank valid tenant history before filtering branch or period. Returning guests
// visited before the selected period, anywhere in the company. First/repeat
// series retain lifetime visit ordinals, including repeats within this period.
// Deleted customer records remain in history; cross-tenant references do not.
const summaryVisitsSQL = `WITH ranked AS (
 SELECT v.customer_id,v.branch_id,v.created_at,
 min(v.created_at) OVER(PARTITION BY v.customer_id) AS first_visit_at,
 row_number() OVER(PARTITION BY v.customer_id ORDER BY v.created_at,v.id) AS ordinal
 FROM visits v
 JOIN customers c ON c.id=v.customer_id AND c.company_id=v.company_id
 JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
 WHERE v.company_id=$1 AND v.reversed_at IS NULL AND v.created_at<=$5 AND v.created_at<$4
), selected AS (
 SELECT customer_id,created_at,ordinal,first_visit_at,created_at>=$3 AS current FROM ranked
 WHERE created_at>=$2 AND ($6::text='' OR branch_id=nullif($6::text,'')::uuid)
), daily AS (
 SELECT (created_at AT TIME ZONE $7)::date AS date,count(*) AS visits,
 count(*) FILTER(WHERE ordinal=1) AS first_visits,
 count(*) FILTER(WHERE ordinal>1) AS repeat_visits
 FROM selected WHERE current GROUP BY 1
)
SELECT count(*) FILTER(WHERE current),count(*) FILTER(WHERE NOT current),
 count(DISTINCT customer_id) FILTER(WHERE current),count(DISTINCT customer_id) FILTER(WHERE NOT current),
 count(DISTINCT customer_id) FILTER(WHERE current AND first_visit_at<$3),count(DISTINCT customer_id) FILTER(WHERE NOT current AND first_visit_at<$2),
 coalesce((SELECT jsonb_agg(jsonb_build_object('date',date,'visits',visits,'firstVisits',first_visits,'repeatVisits',repeat_visits) ORDER BY date) FROM daily),'[]'::jsonb)
FROM selected`

const summaryFlowsSQL = `WITH events AS (
 SELECT 'registrations' AS kind,created_at AS at,1::bigint AS amount FROM customers WHERE company_id=$1
 UNION ALL
 SELECT operation::text,created_at,amount::bigint FROM bonus_ledger WHERE company_id=$1 AND operation IN('credit','debit')
 UNION ALL
 SELECT 'rewards',redeemed_at,1::bigint FROM customer_rewards WHERE company_id=$1 AND redeemed_at IS NOT NULL
)
SELECT kind,coalesce(sum(amount) FILTER(WHERE at>=$3),0)::bigint,
 coalesce(sum(amount) FILTER(WHERE at<$3),0)::bigint
FROM events WHERE at>=$2 AND at<$4 AND at<=$5 GROUP BY kind`

func readAnalyticsSummary(ctx context.Context, tx pgx.Tx, tenant, branch string, period analyticsDateRange, asOf time.Time, balanceAllowed bool) (analyticsSummaryResponse, error) {
	scope := "company"
	var branchID *string
	if branch != "" {
		scope = "branch"
		branchID = &branch
	}
	zone := period.Start.Location().String()
	out := analyticsSummaryResponse{
		Period:         summaryPeriod{period.Start, period.End, zone},
		PreviousPeriod: summaryPeriod{period.PreviousStart, period.PreviousEnd, zone},
		AsOf:           asOf, Scope: summaryScope{scope, branchID},
		Capabilities: summaryCapabilities{BonusRewards: true, BonusBalance: balanceAllowed},
		Series:       make([]summaryDay, 0),
	}
	var visits, previousVisits, active, previousActive, returning, previousReturning int64
	var raw []byte
	err := tx.QueryRow(ctx, summaryVisitsSQL, tenant, period.PreviousStart, period.Start, period.End, asOf, branch, zone).Scan(&visits, &previousVisits, &active, &previousActive, &returning, &previousReturning, &raw)
	if err != nil {
		return out, fmt.Errorf("visits: %w", err)
	}
	var days []summaryDay
	if err = json.Unmarshal(raw, &days); err != nil {
		return out, fmt.Errorf("visit series: %w", err)
	}
	byDate := make(map[string]summaryDay, len(days))
	for _, day := range days {
		byDate[day.Date] = day
	}
	for date := period.Start; date.Before(period.End); date = date.AddDate(0, 0, 1) {
		key := date.Format(time.DateOnly)
		day := byDate[key]
		day.Date = key
		out.Series = append(out.Series, day)
	}
	m := &out.Metrics
	m.Visits = summaryCount(visits, previousVisits, scope)
	m.ActiveGuests = summaryCount(active, previousActive, scope)
	m.ReturningGuests = summaryCount(returning, previousReturning, scope)
	m.ReturningShare = summaryRatio(returning, active, previousReturning, previousActive, scope)
	m.NewRegistrations = summaryCount(0, 0, "company")
	m.BonusCredited = summaryCount(0, 0, "company")
	m.BonusDebited = summaryCount(0, 0, "company")
	m.RewardsRedeemed = summaryCount(0, 0, "company")
	m.BonusBalance = summaryMetric{Scope: "company", State: "unavailable"}
	rows, err := tx.Query(ctx, summaryFlowsSQL, tenant, period.PreviousStart, period.Start, period.End, asOf)
	if err != nil {
		return out, fmt.Errorf("flows: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var kind string
		var current, previous int64
		if err = rows.Scan(&kind, &current, &previous); err != nil {
			return out, fmt.Errorf("flow scan: %w", err)
		}
		metric := summaryCount(current, previous, "company")
		switch kind {
		case "registrations":
			m.NewRegistrations = metric
		case "credit":
			m.BonusCredited = metric
		case "debit":
			m.BonusDebited = metric
		case "rewards":
			m.RewardsRedeemed = metric
		}
	}
	if err = rows.Err(); err != nil {
		return out, fmt.Errorf("flow iteration: %w", err)
	}
	if balanceAllowed {
		var balance int64
		if err = tx.QueryRow(ctx, `SELECT coalesce(sum(total_points),0)::bigint FROM customers WHERE company_id=$1 AND deleted_at IS NULL AND created_at<=$2`, tenant, asOf).Scan(&balance); err != nil {
			return out, fmt.Errorf("balance: %w", err)
		}
		m.BonusBalance = summaryCount(balance, 0, "company")
		m.BonusBalance.Previous = nil
	}
	return out, nil
}
