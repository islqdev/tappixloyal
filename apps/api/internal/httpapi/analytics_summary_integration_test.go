package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type summaryFixture struct {
	db                    *pgxpool.Pool
	companies             [2]string
	branches              [4]string
	customers             [5]string
	owner, manager, staff string
	period                analyticsDateRange
	asOf                  time.Time
}

func newSummaryFixture(t *testing.T) summaryFixture {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated migrated TEST_DATABASE_URL")
	}
	db, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	f := summaryFixture{db: db, asOf: time.Date(2026, 3, 9, 16, 0, 0, 0, time.UTC)}
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	f.period, err = resolveSummaryRange(f.asOf, loc, "custom", "2026-03-08", "2026-03-09")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"sales_transactions", "customer_rewards", "bonus_ledger", "visits", "customers", "company_memberships", "users", "branches", "subscriptions", "companies"} {
			column := "company_id"
			if table == "companies" {
				column = "id"
			}
			for _, tenant := range f.companies {
				if tenant == "" {
					continue
				}
				if _, err := db.Exec(context.Background(), "DELETE FROM "+table+" WHERE "+column+"=$1", tenant); err != nil {
					t.Errorf("cleanup %s: %v", table, err)
				}
			}
		}
	})
	for i := range f.companies {
		if err = db.QueryRow(t.Context(), `INSERT INTO companies(name,slug,timezone) VALUES('Summary fixture','summary-'||gen_random_uuid()::text,'America/New_York') RETURNING id`).Scan(&f.companies[i]); err != nil {
			t.Fatal(err)
		}
	}
	for i := range f.branches {
		if err = db.QueryRow(t.Context(), `INSERT INTO branches(company_id,name,address) VALUES($1,$2,'Fixture') RETURNING id`, f.companies[i/2], fmt.Sprintf("Branch %d", i)).Scan(&f.branches[i]); err != nil {
			t.Fatal(err)
		}
	}
	for i, created := range []string{"2026-03-06T05:00:00Z", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z", "2026-03-09T17:00:00Z", "2026-03-08T05:00:00Z"} {
		tenant := f.companies[0]
		if i == 4 {
			tenant = f.companies[1]
		}
		if err = db.QueryRow(t.Context(), `INSERT INTO customers(company_id,first_name,phone,total_points,created_at) VALUES($1,'Fixture',$2,10,$3) RETURNING id`, tenant, fmt.Sprintf("+7700000000%d", i), summaryTime(t, created)).Scan(&f.customers[i]); err != nil {
			t.Fatal(err)
		}
	}
	f.exec(t, `UPDATE customers SET deleted_at='2026-03-09T15:30:00Z' WHERE id=$1`, f.customers[2])
	for _, v := range []struct {
		customer, branch int
		at               string
	}{
		{0, 1, "2026-03-06T04:59:59Z"}, {0, 1, "2026-03-06T05:00:00Z"},
		{0, 0, "2026-03-08T05:00:00Z"}, {0, 0, "2026-03-09T04:00:00Z"},
		{2, 0, "2026-03-09T15:00:00Z"}, {3, 0, "2026-03-09T17:00:00Z"},
		{0, 0, "2026-03-10T04:00:00Z"}, {4, 2, "2026-03-08T06:00:00Z"}, {4, 3, "2026-03-09T04:00:00Z"},
	} {
		f.visit(t, v.customer, v.branch, v.at)
	}
	// IDs, not insertion order, determine first/repeat when timestamps tie.
	for _, v := range []struct{ suffix, branch int }{{3, 0}, {2, 1}, {1, 0}} {
		f.exec(t, `INSERT INTO visits(id,company_id,branch_id,customer_id,created_at) VALUES($1,$2,$3,$4,'2026-03-08T06:00:00Z')`, fmt.Sprintf("a1000000-0000-0000-0000-%012d", v.suffix), f.companies[0], f.branches[v.branch], f.customers[1])
	}
	// Separate FKs permit legacy cross-tenant references; they must not count.
	f.exec(t, `INSERT INTO visits(company_id,branch_id,customer_id,created_at) VALUES($1,$2,$3,'2026-03-08T06:00:00Z'),($1,$4,$5,'2026-03-08T06:00:00Z')`, f.companies[0], f.branches[0], f.customers[4], f.branches[2], f.customers[0])
	for _, flow := range []struct {
		op, at string
		amount int
	}{{"credit", "2026-03-06T05:00:00Z", 10}, {"debit", "2026-03-07T06:00:00Z", 2}, {"credit", "2026-03-08T05:00:00Z", 30}, {"debit", "2026-03-09T04:00:00Z", 7}, {"credit", "2026-03-09T17:00:00Z", 1000}} {
		f.exec(t, `INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description,created_at) VALUES($1,$2,$3,$4,10,'Fixture',$5)`, f.companies[0], f.customers[0], flow.op, flow.amount, summaryTime(t, flow.at))
	}
	for _, at := range []string{"2026-03-07T06:00:00Z", "2026-03-09T04:00:00Z", "2026-03-09T17:00:00Z"} {
		f.exec(t, `INSERT INTO customer_rewards(company_id,customer_id,name,status,redeemed_at) VALUES($1,$2,'Fixture','redeemed',$3)`, f.companies[0], f.customers[0], summaryTime(t, at))
	}
	f.exec(t, `INSERT INTO customer_rewards(company_id,customer_id,name,status) VALUES($1,$2,'Unredeemed','available')`, f.companies[0], f.customers[0])
	for _, user := range []struct {
		role string
		id   *string
	}{{"owner", &f.owner}, {"manager", &f.manager}, {"staff", &f.staff}} {
		if err = db.QueryRow(t.Context(), `INSERT INTO users(company_id,first_name,email,password_hash,role) VALUES($1,'Fixture',gen_random_uuid()::text||'@example.test','unused','employee') RETURNING id`, f.companies[0]).Scan(user.id); err != nil {
			t.Fatal(err)
		}
		f.exec(t, `INSERT INTO company_memberships(company_id,user_id,role,status) VALUES($1,$2,$3,'active')`, f.companies[0], *user.id, user.role)
	}
	return f
}

func summaryTime(t *testing.T, value string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, value)
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func (f summaryFixture) exec(t *testing.T, query string, args ...any) {
	t.Helper()
	if _, err := f.db.Exec(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}
func (f summaryFixture) visit(t *testing.T, customer, branch int, at string) {
	t.Helper()
	tenant := f.companies[0]
	if customer == 4 {
		tenant = f.companies[1]
	}
	f.exec(t, `INSERT INTO visits(company_id,branch_id,customer_id,created_at) VALUES($1,$2,$3,$4)`, tenant, f.branches[branch], f.customers[customer], summaryTime(t, at))
}
func (f summaryFixture) read(t *testing.T, tenant, branch string, balance bool) analyticsSummaryResponse {
	t.Helper()
	tx, err := f.db.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	out, err := readAnalyticsSummary(t.Context(), tx, tenant, branch, f.period, f.asOf, balance)
	if err != nil {
		t.Fatal(err)
	}
	return out
}
func assertSummaryMetric(t *testing.T, m summaryMetric, current, previous float64, scope string) {
	t.Helper()
	if m.Value == nil || m.Previous == nil || math.Abs(*m.Value-current) > 0.000001 || math.Abs(*m.Previous-previous) > 0.000001 || m.Scope != scope {
		t.Fatalf("metric %+v wanted %v/%v %s", m, current, previous, scope)
	}
}

func TestSummaryGoldenTwoTenantsTwoBranches(t *testing.T) {
	f := newSummaryFixture(t)
	// Returning means a valid visit before the period, not merely ordinal > 1.
	// Only customer 0 has pre-period history; their current visits are in A.
	// Customers first seen during this period still contribute repeat visits
	// (including timestamp ties and cross-branch visits), but are not returning.
	for _, tc := range []struct {
		name, tenant, branch                string
		visits, previous, active, returning float64
		first, repeat                       int64
	}{
		{"company", f.companies[0], "", 6, 1, 3, 1, 2, 4},
		{"branch A", f.companies[0], f.branches[0], 5, 0, 3, 1, 2, 3},
		{"branch B", f.companies[0], f.branches[1], 1, 1, 1, 0, 0, 1},
		{"foreign company", f.companies[1], "", 2, 0, 1, 0, 1, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out := f.read(t, tc.tenant, tc.branch, true)
			scope := "company"
			if tc.branch != "" {
				scope = "branch"
			}
			assertSummaryMetric(t, out.Metrics.Visits, tc.visits, tc.previous, scope)
			if *out.Metrics.ActiveGuests.Value != tc.active || *out.Metrics.ReturningGuests.Value != tc.returning {
				t.Fatalf("guests: %+v", out.Metrics)
			}
			if len(out.Series) != 2 || out.Series[0].Date != "2026-03-08" || out.Series[1].Date != "2026-03-09" {
				t.Fatalf("series: %+v", out.Series)
			}
			var first, repeat, total int64
			for _, day := range out.Series {
				first += day.FirstVisits
				repeat += day.RepeatVisits
				total += day.Visits
				if day.Visits != day.FirstVisits+day.RepeatVisits {
					t.Fatal("daily mismatch")
				}
			}
			if first != tc.first || repeat != tc.repeat || float64(total) != tc.visits {
				t.Fatalf("series sums: %d %d %d", first, repeat, total)
			}
			if tc.tenant == f.companies[0] {
				assertSummaryMetric(t, out.Metrics.NewRegistrations, 2, 1, "company")
				assertSummaryMetric(t, out.Metrics.BonusCredited, 30, 10, "company")
				assertSummaryMetric(t, out.Metrics.BonusDebited, 7, 2, "company")
				assertSummaryMetric(t, out.Metrics.RewardsRedeemed, 1, 1, "company")
				if *out.Metrics.BonusBalance.Value != 20 || out.Metrics.BonusBalance.Previous != nil {
					t.Fatalf("balance: %+v", out.Metrics.BonusBalance)
				}
			}
		})
	}
}

func TestSummaryZeroAndSnapshot(t *testing.T) {
	f := newSummaryFixture(t)
	t.Run("no data and unavailable balance", func(t *testing.T) {
		empty := f
		empty.period, _ = resolveSummaryRange(f.asOf, f.period.Start.Location(), "custom", "2026-01-01", "2026-01-02")
		out := empty.read(t, f.companies[0], "", false)
		assertSummaryMetric(t, out.Metrics.Visits, 0, 0, "company")
		if out.Metrics.Visits.State != "no_data" || out.Metrics.ReturningShare.Value != nil || out.Metrics.ReturningShare.Previous != nil || out.Metrics.BonusBalance.State != "unavailable" || out.Metrics.BonusBalance.Value != nil || len(out.Series) != 2 {
			t.Fatalf("empty: %+v", out)
		}
	})
	t.Run("repeatable read", func(t *testing.T) {
		tx, err := f.db.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(t.Context())
		first, err := readAnalyticsSummary(t.Context(), tx, f.companies[0], "", f.period, f.asOf, false)
		if err != nil {
			t.Fatal(err)
		}
		f.visit(t, 0, 0, "2026-03-09T15:30:00Z")
		second, err := readAnalyticsSummary(t.Context(), tx, f.companies[0], "", f.period, f.asOf, false)
		if err != nil {
			t.Fatal(err)
		}
		if *first.Metrics.Visits.Value != *second.Metrics.Visits.Value {
			t.Fatal("snapshot changed")
		}
		fresh := f.read(t, f.companies[0], "", false)
		if *fresh.Metrics.Visits.Value != 7 {
			t.Fatal("fresh snapshot missed committed visit")
		}
	})
	t.Run("SQL failure surfaces", func(t *testing.T) {
		tx, err := f.db.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(t.Context())
		if _, err = tx.Exec(t.Context(), `SET LOCAL search_path TO pg_catalog`); err != nil {
			t.Fatal(err)
		}
		if _, err = readAnalyticsSummary(t.Context(), tx, f.companies[0], "", f.period, f.asOf, false); err == nil {
			t.Fatal("SQL failure became success")
		}
	})
}

func TestSummaryHTTPBoundary(t *testing.T) {
	f := newSummaryFixture(t)
	a := &api{db: f.db}
	handler := a.requirePermission("analytics.read", http.HandlerFunc(a.analyticsSummary))
	unauthorized := httptest.NewRecorder()
	a.authenticate(handler).ServeHTTP(unauthorized, httptest.NewRequest(http.MethodGet, "/api/v1/analytics/summary", nil))
	if unauthorized.Code != 401 {
		t.Fatalf("unauthenticated: %d", unauthorized.Code)
	}
	for _, query := range []string{"period=invalid", "period=custom&from=2026-02-30&to=2026-03-01", "period=custom&from=2999-01-01&to=2999-01-02"} {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/summary?"+query, nil)
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0], Subject: f.owner, Role: "company_owner"}))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 422 {
			t.Fatalf("invalid period %q: %d %s", query, w.Code, w.Body.String())
		}
	}
	request := func(user, role, query string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/summary?period=custom&from=2026-03-08&to=2026-03-09"+query, nil)
		r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0], Subject: user, Role: role}))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	for _, tc := range []struct {
		name, user, role, query string
		status                  int
	}{
		{"owner", f.owner, "company_owner", "", 200}, {"staff", f.staff, "employee", "", 403}, {"customer", f.owner, "customer", "", 403},
		{"foreign branch", f.owner, "company_owner", "&branchId=" + f.branches[2], 404},
		{"missing branch", f.owner, "company_owner", "&branchId=00000000-0000-0000-0000-000000000001", 404},
		{"invalid branch", f.owner, "company_owner", "&branchId=not-a-uuid", 404},
		{"whitespace branch", f.owner, "company_owner", "&branchId=%20", 404},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := request(tc.user, tc.role, tc.query)
			if w.Code != tc.status {
				t.Fatalf("status %d: %s", w.Code, w.Body.String())
			}
		})
	}
	foreign := request(f.owner, "company_owner", "&branchId="+f.branches[2])
	invalid := request(f.owner, "company_owner", "&branchId=invalid")
	if foreign.Body.String() != invalid.Body.String() {
		t.Fatal("branch existence leaked")
	}
	owner := request(f.owner, "company_owner", "")
	var body struct {
		Data analyticsSummaryResponse `json:"data"`
	}
	if err := json.Unmarshal(owner.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if owner.Header().Get("Cache-Control") != "no-store" || !body.Data.Capabilities.BonusBalance {
		t.Fatal("missing cache/permission metadata")
	}
	f.exec(t, `UPDATE branches SET deleted_at=now() WHERE id=$1`, f.branches[1])
	if w := request(f.owner, "company_owner", "&branchId="+f.branches[1]); w.Code != 404 {
		t.Fatalf("deleted branch %d", w.Code)
	}
	for _, zone := range []string{"Invalid/Zone", "", "Local"} {
		f.exec(t, `UPDATE companies SET timezone=$2 WHERE id=$1`, f.companies[0], zone)
		if w := request(f.owner, "company_owner", ""); w.Code != 500 {
			t.Fatalf("invalid zone %q: %d", zone, w.Code)
		}
	}
}

func TestSummaryHTTPDatabaseFailureIsNotZero(t *testing.T) {
	f := newSummaryFixture(t)
	cfg, err := pgxpool.ParseConfig(os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 1
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, `CREATE TEMP VIEW bonus_ledger AS SELECT * FROM public.bonus_ledger WHERE amount/(amount-amount)>0`)
		return err
	}
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	r := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/summary?period=custom&from=2026-03-08&to=2026-03-09", nil)
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0], Subject: f.owner, Role: "company_owner"}))
	w := httptest.NewRecorder()
	(&api{db: db}).analyticsSummary(w, r)
	var body envelope
	if err = json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != 500 || body.Success || body.Data != nil || body.Error == nil || body.Error.Code != "DATABASE_ERROR" {
		t.Fatalf("failed query became data: %d %s", w.Code, w.Body.String())
	}
}
