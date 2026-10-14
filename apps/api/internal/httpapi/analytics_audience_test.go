package httpapi

import (
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestSummaryAudienceScopeAndRange(t *testing.T) {
	f := newSummaryFixture(t)
	read := func(tenant, branch string) analyticsAudienceResponse {
		t.Helper()
		tx, err := f.db.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(t.Context())
		out, err := readAnalyticsAudience(t.Context(), tx, tenant, branch, f.period, f.asOf)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	for _, tc := range []struct {
		tenant, branch string
		total          int64
	}{{f.companies[0], "", 6}, {f.companies[0], f.branches[0], 5}, {f.companies[0], f.branches[1], 1}, {f.companies[1], "", 2}} {
		out := read(tc.tenant, tc.branch)
		var top, hours int64
		for _, g := range out.TopGuests {
			top += g.Visits
			if g.CustomerID == f.customers[2] && (g.FirstName != "" || g.LastName != "") {
				t.Fatal("deleted name leaked")
			}
		}
		for _, h := range out.PeakHours {
			hours += h.Visits
			if h.Weekday != 0 && h.Weekday != 1 {
				t.Fatalf("wrong local weekday: %+v", h)
			}
		}
		if top != tc.total || hours != tc.total || !out.Period.From.Equal(f.period.Start) || out.CurrentSegments.Scope != "company" || out.CurrentSegments.FrequentGuests.Previous != nil {
			t.Fatalf("audience: %+v", out)
		}
	}
	// Actual visit history is authoritative, not customers.total_visits.
	f.exec(t, `UPDATE customers SET total_visits=999 WHERE company_id=$1`, f.companies[0])
	f.exec(t, `INSERT INTO visits(company_id,branch_id,customer_id,created_at) SELECT $1,$2,$3,'2026-01-01'::timestamptz+n*interval '1 minute' FROM generate_series(1,10) n`, f.companies[0], f.branches[1], f.customers[3])
	out := read(f.companies[0], f.branches[0])
	if *out.CurrentSegments.FrequentGuests.Value != 1 || *out.CurrentSegments.LoyalGuests.Value != 1 || *out.CurrentSegments.AtRiskGuests.Value != 1 {
		t.Fatalf("current segments: %+v", out.CurrentSegments)
	}
}
