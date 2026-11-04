package httpapi

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func businessQADB(t *testing.T, zone string) *pgxpool.Pool {
	t.Helper()
	db := dashboardRegressionDB(t, nil)
	dashboardExec(t, db, `UPDATE companies SET timezone=$2 WHERE id=$1`, dashboardTenant, zone)
	dashboardExec(t, db, `INSERT INTO branches(id,company_id,name,address) VALUES($1,$3,'A','Test'),($2,$3,'B','Test')`, dashboardBranchA, dashboardBranchB, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO customers(id,company_id,first_name,phone,created_at) VALUES($1,$2,'Guest','+77000000001',now()-interval '90 days')`, dashboardCustomer, dashboardTenant)
	return db
}

type businessQADashboard struct {
	Period struct {
		From, To                   time.Time
		Timezone, FromDate, ToDate string
	}
	Metrics, Previous struct{ Visits, Returning int }
	Trend             []struct {
		Date              time.Time
		Visits, Returning int
	}
	Onboarding struct {
		LoyaltyMode                                                     string
		Program, Reward, RewardRequired, Device, TestCustomer, Launched bool
	}
}

func businessQAReadDashboard(t *testing.T, db *pgxpool.Pool, query string) businessQADashboard {
	t.Helper()
	w := dashboardRequest(db, dashboardTenant, query)
	if w.Code != 200 {
		t.Fatalf("dashboard status %d: %s", w.Code, w.Body.String())
	}
	var body struct{ Data businessQADashboard }
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body.Data
}

func businessQAReadSummary(t *testing.T, db *pgxpool.Pool, period analyticsDateRange, asOf time.Time, branch string) analyticsSummaryResponse {
	t.Helper()
	tx, err := db.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	out, err := readAnalyticsSummary(t.Context(), tx, dashboardTenant, branch, period, asOf, false)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestBusinessQAReadinessByMode(t *testing.T) {
	for _, tc := range []struct {
		name, mode, portal, rule string
		stamps, disabled, want   bool
	}{
		{name: "fresh points", mode: "points", portal: `{"loyaltyMode":"points","cashbackPercent":5}`, want: true},
		{name: "invalid points", mode: "points", portal: `{"loyaltyMode":"points","cashbackPercent":"5"}`},
		{name: "points over limit", mode: "points", portal: `{"loyaltyMode":"points","cashbackPercent":51}`},
		{name: "points active flat", mode: "points", portal: `{"loyaltyMode":"points"}`, rule: "active", want: true},
		{name: "points expired flat", mode: "points", portal: `{"loyaltyMode":"points"}`, rule: "expired"},
		{name: "points future flat", mode: "points", portal: `{"loyaltyMode":"points"}`, rule: "future"},
		{name: "fresh discount", mode: "discount", portal: `{"loyaltyMode":"discount","discountValue":10}`, want: true},
		{name: "progressive discount", mode: "discount", portal: `{"loyaltyMode":"discount","discountStart":3}`, want: true},
		{name: "incomplete discount", mode: "discount", portal: `{"loyaltyMode":"discount"}`, rule: "active"},
		{name: "fresh stamps", mode: "stamps", portal: `{"loyaltyMode":"stamps"}`, stamps: true, want: true},
		{name: "disabled stamps", mode: "stamps", portal: `{"loyaltyMode":"stamps"}`, stamps: true, disabled: true},
		{name: "stamps cannot use cashback", mode: "stamps", portal: `{"loyaltyMode":"stamps","cashbackPercent":5}`},
		{name: "legacy flat", portal: `{}`, rule: "active", want: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := businessQADB(t, "Asia/Almaty")
			dashboardExec(t, db, `INSERT INTO company_settings(company_id,branding) VALUES($1,jsonb_build_object('guestPortal',$2::jsonb))`, dashboardTenant, tc.portal)
			if tc.stamps {
				dashboardExec(t, db, `INSERT INTO reward_definitions(id,company_id,name,is_active) VALUES('b1000000-0000-0000-0000-000000000001',$1,'Reward',$2)`, dashboardTenant, !tc.disabled)
				dashboardExec(t, db, `INSERT INTO reward_rules(id,company_id,definition_id,event_type,threshold,is_active) VALUES('b2000000-0000-0000-0000-000000000001',$1,'b1000000-0000-0000-0000-000000000001','visit_created',6,true)`, dashboardTenant)
				dashboardExec(t, db, `UPDATE company_settings SET loyalty_reward_definition_id='b1000000-0000-0000-0000-000000000001',loyalty_reward_rule_id='b2000000-0000-0000-0000-000000000001' WHERE company_id=$1`, dashboardTenant)
			}
			if tc.rule != "" {
				dashboardExec(t, db, `INSERT INTO loyalty_rules(company_id,name,event_type,actions,starts_at,ends_at) VALUES($1,'Points','visit_created','{"amount":20}',CASE WHEN $2='future' THEN now()+interval '1 day' END,CASE WHEN $2='expired' THEN now()-interval '1 day' END)`, dashboardTenant, tc.rule)
			}
			dashboardExec(t, db, `INSERT INTO devices(company_id,branch_id,name,kind) VALUES($1,$2,'Join','qr')`, dashboardTenant, dashboardBranchA)
			dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id) VALUES($1,$2,$3)`, dashboardTenant, dashboardBranchA, dashboardCustomer)
			out := businessQAReadDashboard(t, db, "period=today")
			if out.Onboarding.Program != tc.want || out.Onboarding.Launched != tc.want || out.Metrics.Visits != 1 {
				t.Errorf("readiness=%+v visits=%d, want ready=%v with historical data", out.Onboarding, out.Metrics.Visits, tc.want)
			}
			if out.Onboarding.LoyaltyMode != tc.mode || out.Onboarding.RewardRequired != (tc.mode == "stamps") {
				t.Errorf("mode-aware checklist: %+v", out.Onboarding)
			}
			if tc.mode == "points" || tc.mode == "discount" {
				if !out.Onboarding.Reward {
					t.Error("non-stamp mode must satisfy the inapplicable reward step")
				}
			}
		})
	}
}

func TestBusinessQAInactiveDeviceCannotLaunch(t *testing.T) {
	db := businessQADB(t, "Asia/Almaty")
	dashboardExec(t, db, `INSERT INTO company_settings(company_id,branding) VALUES($1,'{"guestPortal":{"loyaltyMode":"points","cashbackPercent":5}}')`, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO devices(company_id,branch_id,name,kind,is_active) VALUES($1,$2,'Disabled','qr',false)`, dashboardTenant, dashboardBranchA)
	dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id) VALUES($1,$2,$3)`, dashboardTenant, dashboardBranchA, dashboardCustomer)
	out := businessQAReadDashboard(t, db, "period=today")
	if out.Onboarding.Device || out.Onboarding.Launched || !out.Onboarding.Program || out.Metrics.Visits != 1 {
		t.Fatalf("inactive registration device: %+v", out)
	}
}

func TestBusinessQAReturningGuestsUsePeriodStartAndValidHistory(t *testing.T) {
	for _, tc := range []struct {
		name                     string
		old, reversed            bool
		returning, first, repeat float64
	}{
		{name: "first two inside period", first: 1, repeat: 1},
		{name: "reversed old first", old: true, reversed: true, first: 1, repeat: 1},
		{name: "valid old at another branch", old: true, returning: 1, repeat: 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := businessQADB(t, "Asia/Almaty")
			loc, _ := time.LoadLocation("Asia/Almaty")
			asOf := time.Date(2026, 10, 24, 10, 0, 0, 0, loc)
			period, err := resolveSummaryRange(asOf, loc, "custom", "2026-10-23", "2026-10-24")
			if err != nil {
				t.Fatal(err)
			}
			if tc.old {
				dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id,created_at,reversed_at) VALUES($1,$2,$3,$4,CASE WHEN $5 THEN $4::timestamptz END)`, dashboardTenant, dashboardBranchB, dashboardCustomer, period.PreviousStart.Add(-time.Hour), tc.reversed)
			}
			for _, start := range []time.Time{period.PreviousStart, period.Start} {
				for _, offset := range []time.Duration{time.Hour, 2 * time.Hour} {
					dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id,created_at) VALUES($1,$2,$3,$4)`, dashboardTenant, dashboardBranchA, dashboardCustomer, start.Add(offset))
				}
			}
			previous := period
			previous.Start, previous.End = period.PreviousStart, period.Start
			previous.PreviousStart = previous.Start.AddDate(0, 0, -2)
			out := businessQAReadSummary(t, db, previous, asOf, dashboardBranchA)
			assertSummaryMetric(t, out.Metrics.Visits, 2, 0, "branch")
			assertSummaryMetric(t, out.Metrics.ReturningGuests, tc.returning, 0, "branch")
			if len(out.Series) != 2 || float64(out.Series[0].FirstVisits) != tc.first || float64(out.Series[0].RepeatVisits) != tc.repeat {
				t.Fatalf("first/repeat ordinals: %+v", out.Series)
			}
			current := businessQAReadSummary(t, db, period, asOf, dashboardBranchA)
			assertSummaryMetric(t, current.Metrics.ReturningGuests, 1, tc.returning, "branch")
			assertSummaryMetric(t, current.Metrics.ReturningShare, 100, tc.returning*100, "branch")
		})
	}
}

func TestBusinessQAFirstTwoVisitsWithinPeriodAreNotReturning(t *testing.T) {
	for _, tc := range []struct{ name, secondBranch string }{
		{"same branch", dashboardBranchA},
		{"across branches", dashboardBranchB},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := businessQADB(t, "Asia/Almaty")
			loc, err := time.LoadLocation("Asia/Almaty")
			if err != nil {
				t.Fatal(err)
			}
			asOf := time.Now()
			period, err := resolveSummaryRange(asOf, loc, "week", "", "")
			if err != nil {
				t.Fatal(err)
			}
			// No earlier history: even a repeat on a different day/branch does
			// not make this guest returning relative to the period start.
			dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id,created_at) VALUES($1,$2,$3,$4),($1,$5,$3,$6)`, dashboardTenant, dashboardBranchA, dashboardCustomer, period.Start, tc.secondBranch, period.Start.AddDate(0, 0, 1))
			for _, branch := range []string{"", dashboardBranchA, dashboardBranchB} {
				t.Run(branch, func(t *testing.T) {
					var wantFirst, wantRepeat int64
					if branch == "" || branch == dashboardBranchA {
						wantFirst = 1
					}
					if branch == "" || branch == tc.secondBranch {
						wantRepeat = 1
					}
					wantVisits := wantFirst + wantRepeat
					dashboard := businessQAReadDashboard(t, db, "period=7d&branch="+branch)
					if int64(dashboard.Metrics.Visits) != wantVisits || dashboard.Metrics.Returning != 0 || dashboard.Previous.Visits != 0 || dashboard.Previous.Returning != 0 {
						t.Fatalf("dashboard visits/returning=%+v previous=%+v, want %d/0 and 0/0", dashboard.Metrics, dashboard.Previous, wantVisits)
					}
					scope := "company"
					if branch != "" {
						scope = "branch"
					}
					summary := businessQAReadSummary(t, db, period, asOf, branch)
					assertSummaryMetric(t, summary.Metrics.Visits, float64(wantVisits), 0, scope)
					assertSummaryMetric(t, summary.Metrics.ReturningGuests, 0, 0, scope)
					if wantVisits > 0 && (summary.Metrics.ReturningShare.Value == nil || *summary.Metrics.ReturningShare.Value != 0) {
						t.Fatalf("returning share=%+v, want zero for a newly visiting guest", summary.Metrics.ReturningShare)
					}
					if len(summary.Series) != 7 || len(dashboard.Trend) != 7 {
						t.Fatalf("series lengths summary=%d dashboard=%d, want 7", len(summary.Series), len(dashboard.Trend))
					}
					var first, repeat, visits int64
					for i, day := range summary.Series {
						first += day.FirstVisits
						repeat += day.RepeatVisits
						visits += day.Visits
						if day.Visits != day.FirstVisits+day.RepeatVisits || int64(dashboard.Trend[i].Visits) != day.Visits || dashboard.Trend[i].Returning != 0 {
							t.Fatalf("daily first/repeat/returning contract: summary=%+v dashboard=%+v", day, dashboard.Trend[i])
						}
					}
					if first != wantFirst || repeat != wantRepeat || visits != wantVisits {
						t.Fatalf("first/repeat/visits=%d/%d/%d, want %d/%d/%d", first, repeat, visits, wantFirst, wantRepeat, wantVisits)
					}
				})
			}
		})
	}
}

func TestBusinessQADashboardCompanyCalendarMatchesSummary(t *testing.T) {
	for _, zone := range []string{"Asia/Almaty", "Pacific/Kiritimati", "Pacific/Honolulu", "America/New_York"} {
		t.Run(zone, func(t *testing.T) {
			db := businessQADB(t, zone)
			loc, err := time.LoadLocation(zone)
			if err != nil {
				t.Fatal(err)
			}
			asOf := time.Now()
			week, _ := resolveSummaryRange(asOf, loc, "week", "", "")
			for _, at := range []time.Time{week.Start.AddDate(0, 0, -8), week.Start, week.Start.AddDate(0, 0, 1).Add(-time.Microsecond), week.End.AddDate(0, 0, -1), asOf.Add(week.End.Sub(asOf) / 2)} {
				dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id,created_at) VALUES($1,$2,$3,$4)`, dashboardTenant, dashboardBranchA, dashboardCustomer, at)
			}
			dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id,created_at,reversed_at) VALUES($1,$2,$3,$4,$4)`, dashboardTenant, dashboardBranchA, dashboardCustomer, week.Start)
			for _, p := range []struct{ dashboard, summary string }{{"today", "today"}, {"7d", "week"}, {"30d", "month"}, {"month", "this_month"}} {
				for _, branch := range []string{"", dashboardBranchA, dashboardBranchB} {
					period, _ := resolveSummaryRange(asOf, loc, p.summary, "", "")
					out := businessQAReadDashboard(t, db, "period="+p.dashboard+"&branch="+branch)
					summary := businessQAReadSummary(t, db, period, asOf, branch)
					if !out.Period.From.Equal(period.Start) || !out.Period.To.Equal(period.End) || out.Period.Timezone != zone || out.Period.FromDate != period.Start.Format(time.DateOnly) || out.Period.ToDate != period.End.AddDate(0, 0, -1).Format(time.DateOnly) {
						t.Errorf("%s calendar: %+v, want %+v", p.dashboard, out.Period, summary.Period)
					}
					if float64(out.Metrics.Visits) != *summary.Metrics.Visits.Value || float64(out.Metrics.Returning) != *summary.Metrics.ReturningGuests.Value || float64(out.Previous.Visits) != *summary.Metrics.Visits.Previous || float64(out.Previous.Returning) != *summary.Metrics.ReturningGuests.Previous {
						t.Errorf("%s/%s dashboard=%+v/%+v summary=%+v", p.dashboard, branch, out.Metrics, out.Previous, summary.Metrics)
					}
					if len(out.Trend) != len(summary.Series) {
						t.Fatalf("%s trend days=%d summary=%d", p.dashboard, len(out.Trend), len(summary.Series))
					}
					for i, day := range summary.Series {
						if out.Trend[i].Date.In(loc).Format(time.DateOnly) != day.Date || int64(out.Trend[i].Visits) != day.Visits {
							t.Errorf("%s day %d: dashboard=%+v summary=%+v", p.dashboard, i, out.Trend[i], day)
						}
					}
				}
			}
		})
	}
}
