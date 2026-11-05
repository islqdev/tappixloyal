package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func adminBillingSummaryQADB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	db := adminActivityDB(t)
	// All fixtures, including deliberately conflicting history, stay in temp tables.
	dashboardExec(t, db, `CREATE TEMP TABLE subscriptions (LIKE public.subscriptions INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`)
	return db
}

func adminBillingSummaryQARequest(t *testing.T, db *pgxpool.Pool) map[string]any {
	t.Helper()
	w := httptest.NewRecorder()
	(&api{db: db}).adminDashboard(w, httptest.NewRequest(http.MethodGet, "/api/v1/admin/dashboard", nil))
	return loyaltyResponse(t, w, http.StatusOK, "")
}

func assertAdminBillingSummaryQA(t *testing.T, data map[string]any, active, excluded int, byCurrency map[string]float64) {
	t.Helper()
	for key, want := range map[string]any{
		"activeSubscriptions":                 float64(active),
		"monthlyRevenue":                      byCurrency["KZT"],
		"monthlyRevenueCurrency":              "KZT",
		"revenueBasis":                        "subscription_mrr",
		"monthlyRevenueExcludedSubscriptions": float64(excluded),
	} {
		if data[key] != want {
			t.Errorf("%s=%v, want %v", key, data[key], want)
		}
	}
	wantCurrencies := make(map[string]any, len(byCurrency))
	for currency, value := range byCurrency {
		wantCurrencies[currency] = value
	}
	if !reflect.DeepEqual(data["monthlyRevenueByCurrency"], wantCurrencies) {
		t.Errorf("monthlyRevenueByCurrency=%v, want %v", data["monthlyRevenueByCurrency"], wantCurrencies)
	}
}

func TestAdminBillingSummaryQANormalizesAndSeparatesCurrencies(t *testing.T) {
	db := adminBillingSummaryQADB(t)
	dashboardExec(t, db, `INSERT INTO companies(name,slug) SELECT 'Billing '||n,'billing-'||n FROM generate_series(1,8) n`)
	dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,amount,currency,billing_period,starts_at,current_period_ends_at)
	 SELECT c.id,'starter',v.status::subscription_status,v.amount,v.currency,v.period::billing_period,now()-interval '1 day',now()+interval '1 year'
	 FROM (VALUES
	 ('billing-1','active',1000,'KZT','monthly'),
	 ('billing-2','active',12000,'KZT','yearly'),
	 ('billing-3','active',300,'KZT','quarterly'),
	 ('billing-4','active',1200,'USD','yearly'),
	 ('billing-5','active',20,'USD','monthly'),
	 ('billing-6','active',0,'KZT','monthly'),
	 ('billing-7','active',250,'KZT','custom'),
	 ('billing-8','trial',100000,'EUR','monthly')
	 ) v(slug,status,amount,currency,period) JOIN companies c USING(slug)`)
	data := adminBillingSummaryQARequest(t, db)
	assertAdminBillingSummaryQA(t, data, 7, 1, map[string]float64{"KZT": 2100, "USD": 120})
	if data["companies"] != float64(8) || data["customers"] != float64(0) {
		t.Errorf("legacy entity counts changed: %v", data)
	}
}

func TestAdminBillingSummaryQAEligibility(t *testing.T) {
	for _, tc := range []struct {
		name, companyStatus, subscriptionStatus, start, end string
		deleted, cancelled                                  bool
		active                                              int
	}{
		{name: "active", active: 1},
		{name: "open-ended active", end: "", active: 1},
		{name: "ended before worker sweep", end: "-1 second"},
		{name: "end boundary", end: "0 seconds"},
		{name: "future start", start: "1 day"},
		{name: "trial", subscriptionStatus: "trial"},
		{name: "cancelled", subscriptionStatus: "cancelled"},
		{name: "expired", subscriptionStatus: "expired"},
		{name: "past due", subscriptionStatus: "past_due"},
		{name: "blocked company", companyStatus: "blocked"},
		{name: "archived company", companyStatus: "archived"},
		{name: "deleted company", deleted: true},
		{name: "cancellation recorded", cancelled: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := adminBillingSummaryQADB(t)
			companyStatus, subscriptionStatus, start, end := tc.companyStatus, tc.subscriptionStatus, tc.start, tc.end
			if companyStatus == "" {
				companyStatus = "active"
			}
			if subscriptionStatus == "" {
				subscriptionStatus = "active"
			}
			if start == "" {
				start = "-1 day"
			}
			if end == "" && tc.name != "open-ended active" {
				end = "1 day"
			}
			dashboardExec(t, db, `INSERT INTO companies(id,name,slug,status,deleted_at)
			 VALUES($1,'Billing','billing',$2,CASE WHEN $3 THEN now() END)`, dashboardTenant, companyStatus, tc.deleted)
			dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,amount,starts_at,current_period_ends_at,cancelled_at)
			 VALUES($1,'starter',$2,120,now()+$3::interval,now()+nullif($4,'')::interval,CASE WHEN $5 THEN now() END)`,
				dashboardTenant, subscriptionStatus, start, end, tc.cancelled)
			byCurrency := map[string]float64{}
			if tc.active == 1 {
				byCurrency["KZT"] = 120
			}
			assertAdminBillingSummaryQA(t, adminBillingSummaryQARequest(t, db), tc.active, 0, byCurrency)
		})
	}
}

func TestAdminBillingSummaryQALatestSubscriptionWins(t *testing.T) {
	for _, tc := range []struct {
		name, status, start, end string
		active                   int
	}{
		{"latest active only", "active", "-1 day", "1 day", 1},
		{"latest trial suppresses old active", "trial", "-1 day", "1 day", 0},
		{"latest cancelled suppresses old active", "cancelled", "-1 day", "1 day", 0},
		{"latest expired suppresses old active", "expired", "-1 day", "1 day", 0},
		{"latest past due suppresses old active", "past_due", "-1 day", "1 day", 0},
		{"latest unswept expiry suppresses old active", "active", "-1 day", "-1 second", 0},
		{"latest future start suppresses old active", "active", "1 day", "2 days", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := adminBillingSummaryQADB(t)
			dashboardExec(t, db, `INSERT INTO companies(id,name,slug) VALUES($1,'Billing','billing')`, dashboardTenant)
			dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,amount,starts_at,current_period_ends_at,created_at)
			 VALUES($1,'old','active',999,now()-interval '2 days',now()+interval '1 year',now()-interval '2 days'),
			 ($1,'starter',$2,120,now()+$3::interval,now()+$4::interval,now()-interval '1 day')`, dashboardTenant, tc.status, tc.start, tc.end)
			byCurrency := map[string]float64{}
			if tc.active == 1 {
				byCurrency["KZT"] = 120
			}
			assertAdminBillingSummaryQA(t, adminBillingSummaryQARequest(t, db), tc.active, 0, byCurrency)
		})
	}
	t.Run("equal creation times use descending id", func(t *testing.T) {
		db := adminBillingSummaryQADB(t)
		dashboardExec(t, db, `INSERT INTO companies(id,name,slug) VALUES($1,'Billing','billing')`, dashboardTenant)
		dashboardExec(t, db, `INSERT INTO subscriptions(id,company_id,plan_code,status,amount,created_at)
		 VALUES('a1000000-0000-0000-0000-000000000002',$1,'starter','active',120,now()),
		 ('a1000000-0000-0000-0000-000000000001',$1,'old','active',999,now())`, dashboardTenant)
		assertAdminBillingSummaryQA(t, adminBillingSummaryQARequest(t, db), 1, 0, map[string]float64{"KZT": 120})
	})
}

func TestAdminBillingSummaryQAEmptyAndForeignOnly(t *testing.T) {
	db := adminBillingSummaryQADB(t)
	assertAdminBillingSummaryQA(t, adminBillingSummaryQARequest(t, db), 0, 0, map[string]float64{})
	dashboardExec(t, db, `INSERT INTO companies(id,name,slug) VALUES($1,'Billing','billing')`, dashboardTenant)
	assertAdminBillingSummaryQA(t, adminBillingSummaryQARequest(t, db), 0, 0, map[string]float64{})
	dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,amount,currency) VALUES($1,'starter','active',30,'USD')`, dashboardTenant)
	assertAdminBillingSummaryQA(t, adminBillingSummaryQARequest(t, db), 1, 0, map[string]float64{"USD": 30})
}

func TestAdminBillingSummaryQARoundsAfterCurrencyAggregation(t *testing.T) {
	db := adminBillingSummaryQADB(t)
	dashboardExec(t, db, `INSERT INTO companies(name,slug) SELECT 'Billing '||n,'billing-'||n FROM generate_series(1,2) n`)
	dashboardExec(t, db, `INSERT INTO subscriptions(company_id,plan_code,status,amount,billing_period)
	 SELECT id,'starter','active',100,'yearly' FROM companies`)
	assertAdminBillingSummaryQA(t, adminBillingSummaryQARequest(t, db), 2, 0, map[string]float64{"KZT": 16.67})
}

func TestAdminBillingSummaryQADatabaseFailures(t *testing.T) {
	for _, cancelled := range []bool{false, true} {
		name := "query failure"
		if cancelled {
			name = "request cancelled"
		}
		t.Run(name, func(t *testing.T) {
			db := adminBillingSummaryQADB(t)
			r := httptest.NewRequest(http.MethodGet, "/api/v1/admin/dashboard", nil)
			if cancelled {
				ctx, cancel := context.WithCancel(r.Context())
				cancel()
				r = r.WithContext(ctx)
			} else {
				dashboardExec(t, db, `ALTER TABLE subscriptions RENAME COLUMN amount TO unavailable`)
			}
			w := httptest.NewRecorder()
			(&api{db: db}).adminDashboard(w, r)
			loyaltyResponse(t, w, http.StatusInternalServerError, "DATABASE_ERROR")
			var body struct {
				Success bool
				Data    any
				Error   struct{ Message string }
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Success || body.Data != nil || body.Error.Message == "" {
				t.Errorf("failure must not report successful zero metrics: %s", w.Body.String())
			}
		})
	}
}

func TestAdminBillingSummaryQAActivationDefaultsAreFinite(t *testing.T) {
	for _, tc := range []struct {
		name, status, period, wantPeriod string
		years, months, days              int
		amount                           float64
	}{
		{"default monthly", "active", "", "monthly", 0, 1, 0, 100},
		{"monthly", "active", "monthly", "monthly", 0, 1, 0, 100},
		{"yearly", "active", "yearly", "yearly", 1, 0, 0, 1000},
		{"annual alias", "active", "annual", "yearly", 1, 0, 0, 1000},
		{"seven day trial", "trial", "monthly", "monthly", 0, 0, 7, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := sensitiveFixture(t)
			sensitiveExec(t, a, `UPDATE subscriptions SET status='trial',amount=0 WHERE company_id=$1`, sensitiveCompany)
			sensitiveExec(t, a, `UPDATE companies SET status='blocked' WHERE id=$1`, sensitiveCompany)
			before := time.Now().UTC()
			data := loyaltyResponse(t, sensitiveCall(a, a.adminUpdateSubscription, map[string]any{
				"plan": "Start", "status": tc.status, "billingPeriod": tc.period, "reason": "Renew same plan with finite access",
			}, sensitiveCompany, "super_admin"), http.StatusOK, "")
			after := time.Now().UTC()
			var end *time.Time
			var plan, companyStatus string
			var current, cancelled, audits int
			if err := a.db.QueryRow(t.Context(), `SELECT current_period_ends_at,plan_code,
			 (SELECT status FROM companies WHERE id=$1),
			 (SELECT count(*) FROM subscriptions WHERE company_id=$1 AND status IN('active','trial','past_due')),
			 (SELECT count(*) FROM subscriptions WHERE company_id=$1 AND status='cancelled'),
			 (SELECT count(*) FROM audit_logs WHERE company_id=$1 AND action='platform.subscription.updated')
			 FROM subscriptions WHERE company_id=$1 AND status=$2`, sensitiveCompany, tc.status).Scan(&end, &plan, &companyStatus, &current, &cancelled, &audits); err != nil {
				t.Fatal(err)
			}
			if end == nil || end.Before(before.AddDate(tc.years, tc.months, tc.days).Add(-time.Microsecond)) || end.After(after.AddDate(tc.years, tc.months, tc.days)) {
				t.Errorf("end=%v, expected finite %d years/%d months/%d days after activation", end, tc.years, tc.months, tc.days)
			}
			responseEnd, err := time.Parse(time.RFC3339Nano, data["periodEndsAt"].(string))
			if err != nil || end == nil || responseEnd.Sub(*end).Abs() > time.Microsecond {
				t.Errorf("response end=%v does not match stored end=%v: %v", data["periodEndsAt"], end, err)
			}
			if data["billingPeriod"] != tc.wantPeriod || data["amount"] != tc.amount || plan != "starter" || companyStatus != "blocked" || current != 1 || cancelled != 1 || audits != 1 {
				t.Errorf("renewal state: response=%v plan=%s company=%s current=%d cancelled=%d audits=%d", data, plan, companyStatus, current, cancelled, audits)
			}
		})
	}
}

func TestAdminBillingSummaryQARejectsInvalidActivationWithoutMutation(t *testing.T) {
	for _, tc := range []struct{ name, status, period, end string }{
		{"invalid date", "active", "monthly", "not-a-date"},
		{"impossible date", "active", "monthly", "2099-02-30"},
		{"positive infinity", "active", "monthly", "infinity"},
		{"negative infinity", "active", "monthly", "-infinity"},
		{"past active date", "active", "monthly", "2000-01-01"},
		{"past active timestamp", "active", "monthly", "2000-01-01T00:00:00Z"},
		{"past trial date", "trial", "monthly", "2000-01-01"},
		{"year zero", "cancelled", "monthly", "0000-01-01T00:00:00Z"},
		{"unsupported period", "active", "quarterly", ""},
		{"custom period", "active", "custom", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := sensitiveFixture(t)
			before := sensitiveSnapshot(t, a)
			loyaltyResponse(t, sensitiveCall(a, a.adminUpdateSubscription, map[string]any{
				"plan": "Start", "status": tc.status, "billingPeriod": tc.period, "periodEndsAt": tc.end, "reason": "Validate requested subscription period",
			}, sensitiveCompany, "super_admin"), http.StatusUnprocessableEntity, "VALIDATION_ERROR")
			if after := sensitiveSnapshot(t, a); before != after {
				t.Error("invalid activation changed subscription, modules, or audit state")
			}
		})
	}
}

func TestAdminBillingSummaryQAExplicitEnds(t *testing.T) {
	for _, tc := range []struct{ status, end string }{
		{"active", "2099-12-01"},
		{"active", "2099-12-01T12:30:00+05:00"},
		{"trial", "2099-12-01T12:30:00Z"},
		{"expired", "2000-01-01"},
	} {
		t.Run(tc.status+tc.end, func(t *testing.T) {
			a := sensitiveFixture(t)
			data := loyaltyResponse(t, sensitiveCall(a, a.adminUpdateSubscription, map[string]any{
				"plan": "Start", "status": tc.status, "periodEndsAt": tc.end, "reason": "Set explicit subscription end",
			}, sensitiveCompany, "super_admin"), http.StatusOK, "")
			want, err := time.Parse(time.RFC3339, tc.end)
			if err != nil {
				want, err = time.Parse("2006-01-02", tc.end)
			}
			if err != nil {
				t.Fatal(err)
			}
			var end time.Time
			if err := a.db.QueryRow(t.Context(), `SELECT current_period_ends_at FROM subscriptions WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, sensitiveCompany).Scan(&end); err != nil {
				t.Fatal(err)
			}
			if !end.Equal(want) || data["periodEndsAt"] != want.UTC().Format(time.RFC3339Nano) {
				t.Errorf("stored end=%v response=%v, want %v", end, data["periodEndsAt"], want)
			}
		})
	}
}

func TestAdminBillingSummaryQAActivationUsesCatalogCurrency(t *testing.T) {
	for _, period := range []string{"monthly", "yearly"} {
		t.Run(period, func(t *testing.T) {
			a := sensitiveFixture(t)
			sensitiveExec(t, a, `UPDATE plans_v2 SET currency='USD' WHERE code='starter'`)
			sensitiveExec(t, a, `UPDATE companies SET currency='EUR' WHERE id=$1`, sensitiveCompany)
			loyaltyResponse(t, sensitiveCall(a, a.adminUpdateSubscription, map[string]any{
				"plan": "Start", "status": "active", "billingPeriod": period, "reason": "Use catalog subscription currency",
			}, sensitiveCompany, "super_admin"), http.StatusOK, "")
			var subscriptionCurrency, companyCurrency string
			var amount float64
			if err := a.db.QueryRow(t.Context(), `SELECT s.currency,c.currency,s.amount FROM subscriptions s JOIN companies c ON c.id=s.company_id
			 WHERE s.company_id=$1 AND s.status='active'`, sensitiveCompany).Scan(&subscriptionCurrency, &companyCurrency, &amount); err != nil {
				t.Fatal(err)
			}
			wantAmount := float64(100)
			if period == "yearly" {
				wantAmount = 1000
			}
			if subscriptionCurrency != "USD" || companyCurrency != "EUR" || amount != wantAmount {
				t.Errorf("subscription=%s amount=%v company=%s, want USD %v and EUR", subscriptionCurrency, amount, companyCurrency, wantAmount)
			}
		})
	}
}

func TestAdminBillingSummaryQACompanyListLatestEffectiveSubscription(t *testing.T) {
	for _, tc := range []struct{ status, interval, want string }{
		{"active", "-1 second", "expired"},
		{"trial", "-1 second", "expired"},
		{"cancelled", "1 day", "cancelled"},
		{"expired", "1 day", "expired"},
		{"active", "1 day", "active"},
		{"past_due", "-1 second", "past_due"},
	} {
		t.Run(tc.status+tc.interval, func(t *testing.T) {
			a := sensitiveFixture(t)
			sensitiveExec(t, a, `UPDATE subscriptions SET status='expired',created_at=now()-interval '2 days' WHERE company_id=$1`, sensitiveCompany)
			sensitiveExec(t, a, `INSERT INTO subscriptions(company_id,plan_code,status,current_period_ends_at,created_at)
			 VALUES($1,'growth',$2,now()+$3::interval,now()-interval '1 day')`, sensitiveCompany, tc.status, tc.interval)
			sensitiveExec(t, a, `UPDATE companies SET status='blocked' WHERE id=$1`, sensitiveOtherCompany)
			sensitiveExec(t, a, `INSERT INTO companies(name,slug,deleted_at) VALUES('Missing','missing',NULL),('Deleted','deleted',now())`)
			w := httptest.NewRecorder()
			a.adminCompanies(w, httptest.NewRequest(http.MethodGet, "/api/v1/admin/companies", nil))
			var body struct {
				Data []struct {
					ID, Slug, Status, Plan, SubscriptionStatus string
					PeriodEndsAt                               *time.Time
					Customers                                  int
				}
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != http.StatusOK || len(body.Data) != 3 {
				t.Fatalf("company list=%d %s", w.Code, w.Body.String())
			}
			for _, company := range body.Data {
				switch company.ID {
				case sensitiveCompany:
					if company.Plan != "growth" || company.SubscriptionStatus != tc.want || company.PeriodEndsAt == nil || company.Status != "active" || company.Customers != 1 {
						t.Errorf("latest subscription not represented: %+v", company)
					}
				case sensitiveOtherCompany:
					if company.Status != "blocked" || company.SubscriptionStatus != "active" || company.PeriodEndsAt != nil {
						t.Errorf("company and subscription states were conflated: %+v", company)
					}
				default:
					if company.Slug != "missing" || company.SubscriptionStatus != "expired" || company.PeriodEndsAt != nil {
						t.Errorf("missing subscription state: %+v", company)
					}
				}
			}
		})
	}
}
