package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const dashboardTenant = "91000000-0000-0000-0000-000000000001"
const dashboardOtherTenant = "91000000-0000-0000-0000-000000000002"
const dashboardBranchA = "92000000-0000-0000-0000-000000000001"
const dashboardBranchB = "92000000-0000-0000-0000-000000000002"
const dashboardCustomer = "94000000-0000-0000-0000-000000000001"

// Clone the migrated schema into one connection's temporary namespace. Fixtures
// and failure injection never modify shared QA data, even when tests fail.
func dashboardRegressionDB(t *testing.T, tracer pgx.QueryTracer) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated migrated TEST_DATABASE_URL")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 1
	cfg.ConnConfig.Tracer = tracer
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		for _, table := range []string{"companies", "visits", "customers", "customer_rewards", "loyalty_rules", "branches", "users", "devices", "company_settings", "reward_definitions", "reward_rules", "bonus_ledger"} {
			if _, err := conn.Exec(ctx, "CREATE TEMP TABLE "+table+" (LIKE public."+table+" INCLUDING DEFAULTS)"); err != nil {
				return err
			}
		}
		// The public insert trigger assigns this field; LIKE does not copy triggers.
		_, err := conn.Exec(ctx, `ALTER TABLE customers ALTER COLUMN customer_code SET DEFAULT '123456'`)
		return err
	}
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	// Dashboard dates now come from the company, and readiness reads reward rules.
	// Use UTC explicitly so these fixtures do not depend on the process timezone.
	dashboardExec(t, db, `INSERT INTO companies(id,name,slug,timezone) VALUES($1,'Dashboard fixture','dashboard-fixture','UTC')`, dashboardTenant)
	return db
}

func dashboardExec(t *testing.T, db *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := db.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func dashboardRequest(db *pgxpool.Pool, tenant, query string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, "/api/v1/dashboard?"+query, nil)
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: tenant}))
	w := httptest.NewRecorder()
	(&api{db: db}).dashboardV2(w, r)
	return w
}

func TestDashboardPostgresTrendMatchesKPI(t *testing.T) {
	db := dashboardRegressionDB(t, nil)
	now := time.Now().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	dashboardExec(t, db, `INSERT INTO branches(id,company_id,name,address) VALUES($1,$3,'A','Test'),($2,$3,'B','Test')`, dashboardBranchA, dashboardBranchB, dashboardTenant)
	dashboardExec(t, db, `INSERT INTO customers(id,company_id,first_name,phone,created_at) VALUES($1,$2,'Test','+77000000001',$3)`, dashboardCustomer, dashboardTenant, today)
	dashboardExec(t, db, `INSERT INTO customers(company_id,first_name,phone,created_at,deleted_at) VALUES($1,'Deleted','+77000000002',$2,$2)`, dashboardTenant, today)
	for _, status := range []string{"available", "reserved", "redeemed", "expired"} {
		dashboardExec(t, db, `INSERT INTO customer_rewards(company_id,customer_id,name,status,issued_at) VALUES($1,$2,'Test',$3,$4)`, dashboardTenant, dashboardCustomer, status, today)
	}
	type visit struct {
		at             time.Time
		branch, tenant string
		reversed       bool
	}
	var visits []visit
	for _, offset := range []int{-60, -59, -30, -29, -7, -6, -1, 0, 1} {
		for _, branch := range []string{dashboardBranchA, dashboardBranchB} {
			visits = append(visits, visit{today.AddDate(0, 0, offset), branch, dashboardTenant, false})
		}
	}
	visits = append(visits,
		visit{today.AddDate(0, 0, 1).Add(-time.Microsecond), dashboardBranchA, dashboardTenant, false},
		visit{today, dashboardBranchA, dashboardTenant, true},
		visit{today, dashboardBranchA, dashboardOtherTenant, false},
	)
	for _, v := range visits {
		var reversed any
		if v.reversed {
			reversed = today
		}
		dashboardExec(t, db, `INSERT INTO visits(company_id,branch_id,customer_id,created_at,reversed_at) VALUES($1,$2,$3,$4,$5)`, v.tenant, v.branch, dashboardCustomer, v.at, reversed)
	}
	for _, period := range []struct {
		key  string
		days int
	}{{"today", 1}, {"7d", 7}, {"30d", 30}, {"month", today.Day()}} {
		for _, branch := range []string{"", dashboardBranchA, dashboardBranchB, "92000000-0000-0000-0000-000000000099"} {
			t.Run(period.key+"/"+branch, func(t *testing.T) {
				w := dashboardRequest(db, dashboardTenant, "period="+period.key+"&branch="+branch)
				if w.Code != 200 {
					t.Fatalf("status %d: %s", w.Code, w.Body.String())
				}
				var body struct {
					Data struct {
						Metrics, Previous struct{ Visits, Customers, Returning, Rewards int }
						Trend             []struct {
							Date                                         time.Time
							Value, Visits, Customers, Returning, Rewards int
						}
					}
				}
				if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
					t.Fatal(err)
				}
				start, end := today.AddDate(0, 0, 1-period.days), today.AddDate(0, 0, 1)
				previousStart := start.Add(-end.Sub(start))
				want, wantPrevious := 0, 0
				byDate := map[string]int{}
				for _, v := range visits {
					// Both endpoints cap visits at their snapshot, even when the
					// calendar interval includes a future timestamp later today.
					if v.tenant != dashboardTenant || v.reversed || v.at.After(now) || (branch != "" && v.branch != branch) {
						continue
					}
					if !v.at.Before(start) && v.at.Before(end) {
						want++
						byDate[v.at.Format("2006-01-02")]++
					}
					if !v.at.Before(previousStart) && v.at.Before(start) {
						wantPrevious++
					}
				}
				if body.Data.Metrics.Visits != want || body.Data.Previous.Visits != wantPrevious {
					t.Fatalf("visits current/previous = %d/%d, want %d/%d", body.Data.Metrics.Visits, body.Data.Previous.Visits, want, wantPrevious)
				}
				if len(body.Data.Trend) != period.days {
					t.Fatalf("trend has %d days, want %d", len(body.Data.Trend), period.days)
				}
				total, customers, rewards := 0, 0, 0
				for i, point := range body.Data.Trend {
					date := start.AddDate(0, 0, i).Format("2006-01-02")
					if point.Date.Format("2006-01-02") != date || point.Visits != byDate[date] || point.Value != point.Visits {
						t.Fatalf("day %s: %+v, want visits %d", date, point, byDate[date])
					}
					total += point.Visits
					customers += point.Customers
					rewards += point.Rewards
				}
				if total != body.Data.Metrics.Visits || customers != body.Data.Metrics.Customers || rewards != body.Data.Metrics.Rewards {
					t.Fatalf("series/KPI mismatch: sums %d/%d/%d, metrics %+v", total, customers, rewards, body.Data.Metrics)
				}
				// Registrations/rewards remain company-wide even with a branch filter.
				if customers != 1 || rewards != 3 {
					t.Fatalf("company metrics: customers %d rewards %d", customers, rewards)
				}
				// Returning guests are distinct over the period, not a sum of daily uniques.
				wantReturning := 0
				if want > 0 {
					wantReturning = 1
				}
				if body.Data.Metrics.Returning != wantReturning {
					t.Fatalf("returning = %d, want %d", body.Data.Metrics.Returning, wantReturning)
				}
			})
		}
	}
}

// Cancel only the trend query, after all KPI queries have succeeded.
type dashboardTrendFailure struct{}

func (dashboardTrendFailure) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if strings.Contains(data.SQL, "WITH days AS") {
		ctx, cancel := context.WithCancel(ctx)
		cancel()
		return ctx
	}
	return ctx
}
func (dashboardTrendFailure) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestDashboardPostgresFailuresAreNotZero(t *testing.T) {
	for _, tc := range []struct {
		name, setup string
		tracer      pgx.QueryTracer
	}{
		{"trend query", "", dashboardTrendFailure{}},
		{"onboarding query", `ALTER TABLE devices RENAME COLUMN company_id TO unavailable`, nil},
		{"customer scan", `ALTER TABLE customers ALTER COLUMN first_name DROP NOT NULL; INSERT INTO customers(company_id,phone) VALUES('` + dashboardTenant + `','+77000000001')`, nil},
		{"customer rows", `ALTER TABLE customers RENAME TO customer_source; CREATE TEMP VIEW customers AS SELECT *, (1 / (total_points - total_points))::text AS first_name FROM (SELECT company_id,id,last_name,phone,total_points,total_visits,created_at,deleted_at FROM customer_source) c; INSERT INTO customer_source(company_id,first_name,phone) VALUES('` + dashboardTenant + `','Test','+77000000001')`, nil},
		{"latest visits query", `ALTER TABLE branches RENAME COLUMN name TO unavailable`, nil},
		{"bonus query", `ALTER TABLE bonus_ledger RENAME COLUMN amount TO unavailable`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := dashboardRegressionDB(t, tc.tracer)
			if tc.setup != "" {
				dashboardExec(t, db, tc.setup)
			}
			w := dashboardRequest(db, dashboardTenant, "period=7d")
			var body envelope
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != 500 || body.Success || body.Data != nil || body.Error == nil || body.Error.Code != "DATABASE_ERROR" {
				t.Fatalf("failed query became data: %d %s", w.Code, w.Body.String())
			}
		})
	}
}

type dashboardConcurrentVisit struct{ insert func() }

func (tracer *dashboardConcurrentVisit) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if tracer.insert != nil && strings.Contains(data.SQL, "WITH days AS") {
		insert := tracer.insert
		tracer.insert = nil
		insert()
	}
	return ctx
}
func (*dashboardConcurrentVisit) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestDashboardPostgresConcurrentVisitUsesOneSnapshot(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated migrated TEST_DATABASE_URL")
	}
	writer, err := pgxpool.New(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(writer.Close)
	var tenant, branch, customer string
	if err = writer.QueryRow(t.Context(), `INSERT INTO companies(name,slug) VALUES('Dashboard snapshot','dashboard-'||gen_random_uuid()::text) RETURNING id`).Scan(&tenant); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"visits", "customers", "branches", "companies"} {
			column := "company_id"
			if table == "companies" {
				column = "id"
			}
			if _, err := writer.Exec(context.Background(), "DELETE FROM "+table+" WHERE "+column+"=$1", tenant); err != nil {
				t.Errorf("cleanup %s: %v", table, err)
			}
		}
	})
	if err = writer.QueryRow(t.Context(), `INSERT INTO branches(company_id,name,address) VALUES($1,'Snapshot','Test') RETURNING id`, tenant).Scan(&branch); err != nil {
		t.Fatal(err)
	}
	if err = writer.QueryRow(t.Context(), `INSERT INTO customers(company_id,first_name,phone) VALUES($1,'Snapshot','+77000000001') RETURNING id`, tenant).Scan(&customer); err != nil {
		t.Fatal(err)
	}
	insert := func() {
		dashboardExec(t, writer, `INSERT INTO visits(company_id,branch_id,customer_id) VALUES($1,$2,$3)`, tenant, branch, customer)
	}
	insert()
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	tracer := &dashboardConcurrentVisit{insert: insert}
	cfg.ConnConfig.Tracer = tracer
	reader, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reader.Close)
	for _, want := range []int{1, 2} {
		w := dashboardRequest(reader, tenant, "period=today")
		if w.Code != 200 {
			t.Fatalf("status %d: %s", w.Code, w.Body.String())
		}
		var body struct {
			Data struct {
				Metrics struct{ Visits int }
				Trend   []struct{ Visits int }
			}
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Data.Metrics.Visits != want || len(body.Data.Trend) != 1 || body.Data.Trend[0].Visits != want {
			t.Fatalf("expected coherent snapshot with %d visits: %s", want, w.Body.String())
		}
	}
	if tracer.insert != nil {
		t.Fatal("concurrent insert was not exercised")
	}
}
