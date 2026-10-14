package httpapi

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

type audienceGuest struct {
	CustomerID string `json:"customerId"`
	FirstName  string `json:"firstName"`
	LastName   string `json:"lastName"`
	Visits     int64  `json:"visits"`
}
type audienceHour struct {
	Weekday int   `json:"weekday"`
	Hour    int   `json:"hour"`
	Visits  int64 `json:"visits"`
}
type analyticsAudienceResponse struct {
	Period          summaryPeriod   `json:"period"`
	PreviousPeriod  summaryPeriod   `json:"previousPeriod"`
	AsOf            time.Time       `json:"asOf"`
	Scope           summaryScope    `json:"scope"`
	TopGuests       []audienceGuest `json:"topGuests"`
	PeakHours       []audienceHour  `json:"peakHours"`
	CurrentSegments struct {
		Scope          string        `json:"scope"`
		InactiveSince  time.Time     `json:"inactiveSince"`
		FrequentGuests summaryMetric `json:"frequentGuests"`
		LoyalGuests    summaryMetric `json:"loyalGuests"`
		AtRiskGuests   summaryMetric `json:"atRiskGuests"`
	} `json:"currentSegments"`
}

const audienceSelectedVisitsSQL = `FROM visits v
 JOIN customers c ON c.id=v.customer_id AND c.company_id=v.company_id
 JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
 WHERE v.company_id=$1 AND v.created_at>=$2 AND v.created_at<$3 AND v.created_at<=$4
 AND ($5::text='' OR v.branch_id=nullif($5::text,'')::uuid)`

func readAnalyticsAudience(ctx context.Context, tx pgx.Tx, tenant, branch string, period analyticsDateRange, asOf time.Time) (analyticsAudienceResponse, error) {
	zone := period.Start.Location().String()
	out := analyticsAudienceResponse{Period: summaryPeriod{period.Start, period.End, zone}, PreviousPeriod: summaryPeriod{period.PreviousStart, period.PreviousEnd, zone}, AsOf: asOf, Scope: summaryScope{Type: "company"}, TopGuests: []audienceGuest{}, PeakHours: []audienceHour{}}
	if branch != "" {
		out.Scope = summaryScope{Type: "branch", BranchID: &branch}
	}
	rows, err := tx.Query(ctx, `SELECT c.id,CASE WHEN c.deleted_at IS NULL THEN c.first_name ELSE '' END,CASE WHEN c.deleted_at IS NULL THEN c.last_name ELSE '' END,count(*) `+audienceSelectedVisitsSQL+` GROUP BY c.id ORDER BY count(*) DESC,c.id LIMIT 10`, tenant, period.Start, period.End, asOf, branch)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var guest audienceGuest
		if err = rows.Scan(&guest.CustomerID, &guest.FirstName, &guest.LastName, &guest.Visits); err != nil {
			rows.Close()
			return out, err
		}
		out.TopGuests = append(out.TopGuests, guest)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return out, err
	}
	rows.Close()
	rows, err = tx.Query(ctx, `SELECT extract(dow FROM v.created_at AT TIME ZONE $6)::int,extract(hour FROM v.created_at AT TIME ZONE $6)::int,count(*) `+audienceSelectedVisitsSQL+` GROUP BY 1,2 ORDER BY 1,2`, tenant, period.Start, period.End, asOf, branch, zone)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var hour audienceHour
		if err = rows.Scan(&hour.Weekday, &hour.Hour, &hour.Visits); err != nil {
			rows.Close()
			return out, err
		}
		out.PeakHours = append(out.PeakHours, hour)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return out, err
	}
	rows.Close()
	local := asOf.In(period.Start.Location())
	cutoff := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, local.Location()).AddDate(0, 0, -45)
	var frequent, loyal, atRisk int64
	err = tx.QueryRow(ctx, `WITH history AS (
 SELECT c.id,count(*) AS visits,max(v.created_at) AS latest FROM visits v
 JOIN customers c ON c.id=v.customer_id AND c.company_id=v.company_id AND c.deleted_at IS NULL
 JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
 WHERE v.company_id=$1 AND v.created_at<=$2 GROUP BY c.id
 ) SELECT count(*) FILTER(WHERE visits>=5),count(*) FILTER(WHERE visits>=10),count(*) FILTER(WHERE latest<$3) FROM history`, tenant, asOf, cutoff).Scan(&frequent, &loyal, &atRisk)
	if err != nil {
		return out, err
	}
	out.CurrentSegments.Scope = "company"
	out.CurrentSegments.InactiveSince = cutoff
	out.CurrentSegments.FrequentGuests = summaryCount(frequent, 0, "company")
	out.CurrentSegments.FrequentGuests.Previous = nil
	out.CurrentSegments.LoyalGuests = summaryCount(loyal, 0, "company")
	out.CurrentSegments.LoyalGuests.Previous = nil
	out.CurrentSegments.AtRiskGuests = summaryCount(atRisk, 0, "company")
	out.CurrentSegments.AtRiskGuests.Previous = nil
	return out, nil
}
