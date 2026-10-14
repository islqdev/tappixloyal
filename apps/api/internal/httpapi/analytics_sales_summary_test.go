package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestSummarySalesScopedCurrencyAndExclusions(t *testing.T) {
	f := newSummaryFixture(t)
	for _, sale := range []struct {
		branch               int
		at, status, currency string
		amount               int
		sandbox              bool
	}{
		{0, "2026-03-06T05:00:00Z", "completed", "KZT", 10, false},
		{0, "2026-03-08T05:00:00Z", "completed", "KZT", 30, false},
		{1, "2026-03-09T04:00:00Z", "completed", "KZT", 70, false},
		{0, "2026-03-09T05:00:00Z", "completed", "KZT", 1000, true},
		{0, "2026-03-09T05:00:00Z", "refunded", "KZT", 1000, false},
		{0, "2026-03-09T05:00:00Z", "pending", "KZT", 1000, false},
		{0, "2026-03-09T17:00:00Z", "completed", "KZT", 1000, false},
		{0, "2026-03-10T04:00:00Z", "completed", "KZT", 1000, false},
		{2, "2026-03-09T04:00:00Z", "completed", "USD", 1000, false},
	} {
		tenant := f.companies[0]
		if sale.branch == 2 {
			tenant = f.companies[1]
		}
		f.exec(t, `INSERT INTO sales_transactions(company_id,branch_id,provider,external_id,occurred_at,status,currency,gross_amount,net_amount,sandbox) VALUES($1,$2,'fixture',gen_random_uuid()::text,$3,$4,$5,$6,$6,$7)`, tenant, f.branches[sale.branch], summaryTime(t, sale.at), sale.status, sale.currency, sale.amount, sale.sandbox)
	}
	read := func(branch string) analyticsSalesResponse {
		t.Helper()
		tx, err := f.db.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(t.Context())
		out, err := readAnalyticsSalesSummary(t.Context(), tx, f.companies[0], branch, f.period, f.asOf)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	all := read("")
	assertSummaryMetric(t, all.Metrics.Revenue, 100, 10, "company")
	assertSummaryMetric(t, all.Metrics.Transactions, 2, 1, "company")
	assertSummaryMetric(t, all.Metrics.AverageCheck, 50, 10, "company")
	branch := read(f.branches[0])
	assertSummaryMetric(t, branch.Metrics.Revenue, 30, 10, "branch")
	if all.Currency == nil || *all.Currency != "KZT" {
		t.Fatal("missing currency")
	}
	f.exec(t, `INSERT INTO sales_transactions(company_id,branch_id,provider,external_id,occurred_at,currency,gross_amount,net_amount) VALUES($1,$2,'fixture',gen_random_uuid()::text,'2026-03-09T04:00:00Z','USD',5,5)`, f.companies[0], f.branches[1])
	mixed := read("")
	if mixed.Currency != nil || mixed.UnavailableReason == nil || *mixed.UnavailableReason != "mixed_currencies" || mixed.Metrics.Revenue.Value != nil || mixed.Metrics.Revenue.State != "unavailable" || *mixed.Metrics.Transactions.Value != 3 {
		t.Fatalf("mixed currencies: %+v", mixed)
	}
	branch = read(f.branches[0])
	assertSummaryMetric(t, branch.Metrics.Revenue, 30, 10, "branch")
	f.period, _ = resolveSummaryRange(f.asOf, f.period.Start.Location(), "custom", "2026-01-01", "2026-01-02")
	empty := read("")
	assertSummaryMetric(t, empty.Metrics.Revenue, 0, 0, "company")
	if empty.Metrics.Revenue.State != "no_data" || empty.Metrics.AverageCheck.Value != nil || empty.Metrics.AverageCheck.Previous != nil || empty.Currency != nil {
		t.Fatalf("empty sales: %+v", empty)
	}
}

func TestSummarySalesFeatureGates(t *testing.T) {
	f := newSummaryFixture(t)
	a := &api{db: f.db}
	request := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/sales-summary", nil)
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0], Subject: f.owner, Role: "company_owner"}))
		w := httptest.NewRecorder()
		a.requirePermission("analytics.read", http.HandlerFunc(a.analyticsSalesSummary)).ServeHTTP(w, r)
		return w
	}
	assertSalesCapability := func(want bool) {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/summary", nil)
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0], Subject: f.owner, Role: "company_owner"}))
		w := httptest.NewRecorder()
		a.requirePermission("analytics.read", http.HandlerFunc(a.analyticsSummary)).ServeHTTP(w, r)
		var body struct {
			Data analyticsSummaryResponse `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if w.Code != 200 || body.Data.Capabilities.Sales != want {
			t.Fatalf("sales capability want %t: %d %s", want, w.Code, w.Body.String())
		}
	}
	t.Setenv("TAPPIX_POS_INTEGRATIONS_ENABLED", "false")
	if w := request(); w.Code != 503 {
		t.Fatalf("flag: %d %s", w.Code, w.Body.String())
	}
	assertSalesCapability(false)
	t.Setenv("TAPPIX_POS_INTEGRATIONS_ENABLED", "true")
	if w := request(); w.Code != 403 {
		t.Fatalf("plan: %d %s", w.Code, w.Body.String())
	}
	assertSalesCapability(false)
	f.exec(t, `INSERT INTO subscriptions(company_id,plan_code,status,billing_period) VALUES($1,'pro','active','monthly')`, f.companies[0])
	if w := request(); w.Code != 200 {
		t.Fatalf("enabled: %d %s", w.Code, w.Body.String())
	}
	assertSalesCapability(true)
	for _, tc := range []struct {
		user    string
		allowed bool
	}{{f.owner, true}, {f.staff, false}} {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/sales-summary", nil)
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0], Subject: tc.user, Role: "employee"}))
		w := httptest.NewRecorder()
		a.requirePermission("analytics.read", http.HandlerFunc(a.analyticsSalesSummary)).ServeHTTP(w, r)
		if (w.Code == 200) != tc.allowed {
			t.Fatalf("permission: %d %s", w.Code, w.Body.String())
		}
		w = httptest.NewRecorder()
		a.requirePermission("analytics.read", http.HandlerFunc(a.analyticsSummary)).ServeHTTP(w, r)
		if !tc.allowed {
			if w.Code != http.StatusForbidden {
				t.Fatalf("summary permission: %d %s", w.Code, w.Body.String())
			}
			continue
		}
		var body struct {
			Data analyticsSummaryResponse `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if w.Code != 200 || body.Data.Capabilities.Sales != tc.allowed {
			t.Fatalf("capability: %d %s", w.Code, w.Body.String())
		}
	}
}
