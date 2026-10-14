package httpapi

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

type analyticsSalesResponse struct {
	Period            summaryPeriod `json:"period"`
	PreviousPeriod    summaryPeriod `json:"previousPeriod"`
	AsOf              time.Time     `json:"asOf"`
	Scope             summaryScope  `json:"scope"`
	Currency          *string       `json:"currency"`
	UnavailableReason *string       `json:"unavailableReason"`
	Metrics           struct {
		Revenue      summaryMetric `json:"revenue"`
		Transactions summaryMetric `json:"transactions"`
		AverageCheck summaryMetric `json:"averageCheck"`
	} `json:"metrics"`
}

func readAnalyticsSalesSummary(ctx context.Context, tx pgx.Tx, tenant, branch string, period analyticsDateRange, asOf time.Time) (analyticsSalesResponse, error) {
	out := analyticsSalesResponse{
		Period:         summaryPeriod{period.Start, period.End, period.Start.Location().String()},
		PreviousPeriod: summaryPeriod{period.PreviousStart, period.PreviousEnd, period.Start.Location().String()},
		AsOf:           asOf, Scope: summaryScope{Type: "company"},
	}
	if branch != "" {
		out.Scope = summaryScope{Type: "branch", BranchID: &branch}
	}
	var current, previous, currencies int64
	var revenue, previousRevenue float64
	var currency string
	err := tx.QueryRow(ctx, `SELECT count(*) FILTER(WHERE occurred_at>=$3),count(*) FILTER(WHERE occurred_at<$3),
 coalesce(sum(net_amount) FILTER(WHERE occurred_at>=$3),0)::float8,
 coalesce(sum(net_amount) FILTER(WHERE occurred_at<$3),0)::float8,
 count(DISTINCT currency),coalesce(min(currency),'')
 FROM sales_transactions WHERE company_id=$1 AND occurred_at>=$2 AND occurred_at<$4 AND occurred_at<=$5
 AND status='completed' AND NOT sandbox AND ($6::text='' OR branch_id=nullif($6::text,'')::uuid)`, tenant, period.PreviousStart, period.Start, period.End, asOf, branch).Scan(&current, &previous, &revenue, &previousRevenue, &currencies, &currency)
	if err != nil {
		return out, err
	}
	out.Metrics.Transactions = summaryCount(current, previous, out.Scope.Type)
	if currencies > 1 {
		reason := "mixed_currencies"
		out.UnavailableReason = &reason
		out.Metrics.Revenue = summaryMetric{Scope: out.Scope.Type, State: "unavailable"}
		out.Metrics.AverageCheck = summaryMetric{Scope: out.Scope.Type, State: "unavailable"}
		return out, nil
	}
	if currencies == 1 {
		out.Currency = &currency
	}
	state := "ready"
	if current == 0 {
		state = "no_data"
	}
	out.Metrics.Revenue = summaryMetric{Value: &revenue, Previous: &previousRevenue, Scope: out.Scope.Type, State: state}
	out.Metrics.AverageCheck = summaryMetric{Scope: out.Scope.Type, State: state}
	if current > 0 {
		v := revenue / float64(current)
		out.Metrics.AverageCheck.Value = &v
	}
	if previous > 0 {
		v := previousRevenue / float64(previous)
		out.Metrics.AverageCheck.Previous = &v
	}
	return out, nil
}
