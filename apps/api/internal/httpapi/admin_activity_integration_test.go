package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func adminActivityDB(t *testing.T) *pgxpool.Pool {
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
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		for _, table := range []string{"companies", "customers", "users", "company_memberships", "visits", "branches", "customer_rewards"} {
			if _, err := conn.Exec(ctx, "CREATE TEMP TABLE "+table+" (LIKE public."+table+" INCLUDING DEFAULTS)"); err != nil {
				return err
			}
		}
		_, err := conn.Exec(ctx, `ALTER TABLE customers ALTER COLUMN customer_code SET DEFAULT '123456'`)
		return err
	}
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

func adminActivityFixtures(t *testing.T, db *pgxpool.Pool) adminActivityFilter {
	t.Helper()
	f, err := parseAdminActivityFilter(httptest.NewRequest("GET", "/?period=today", nil), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	dashboardExec(t, db, `INSERT INTO companies(id,name,slug) VALUES($1,'Coffee','coffee'),($2,'Salon','salon')`, dashboardTenant, dashboardOtherTenant)
	dashboardExec(t, db, `INSERT INTO customers(id,company_id,first_name,phone,created_at) VALUES($1,$2,'Guest','+77000000000',$3),('94000000-0000-0000-0000-000000000002',$2,'Other guest','+77000000001',$3)`, dashboardCustomer, dashboardTenant, f.Start)
	dashboardExec(t, db, `INSERT INTO users(company_id,first_name,email,password_hash,role) VALUES($1,'Owner','owner@example.test','never-return-this','company_owner')`, dashboardTenant)
	for _, v := range []struct {
		company  string
		at       time.Time
		reversed bool
	}{
		{dashboardTenant, f.Start, false}, {dashboardTenant, f.Start, false},
		{dashboardTenant, f.Start.Add(-time.Microsecond), false}, {dashboardTenant, f.End, false},
		{dashboardTenant, f.Start, true}, {dashboardOtherTenant, f.Start, false},
	} {
		var reversed any
		if v.reversed {
			reversed = f.Start
		}
		dashboardExec(t, db, `INSERT INTO visits(company_id,customer_id,branch_id,created_at,reversed_at) VALUES($1,$2,$3,$4,$5)`, v.company, dashboardCustomer, dashboardBranchA, v.at, reversed)
	}
	dashboardExec(t, db, `INSERT INTO customer_rewards(company_id,customer_id,name,status,redeemed_at) VALUES($1,$2,'Coffee','redeemed',$3),($1,$2,'Available','available',NULL)`, dashboardTenant, dashboardCustomer, f.Start)
	return f
}

func TestAdminActivityPostgresCounts(t *testing.T) {
	db := adminActivityDB(t)
	f := adminActivityFixtures(t, db)
	for _, tc := range []struct {
		company                                                            string
		visits, visitors, guests, registrations, staff, rewards, companies int
	}{
		{"", 3, 2, 2, 2, 1, 1, 2}, {dashboardTenant, 2, 1, 2, 2, 1, 1, 1}, {dashboardOtherTenant, 1, 1, 0, 0, 0, 0, 1},
		{"91000000-0000-0000-0000-000000000099", 0, 0, 0, 0, 0, 0, 0},
	} {
		var raw []byte
		if err := db.QueryRow(t.Context(), adminActivitySQL, tc.company, f.Start, f.End, f.AsOf).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var data struct {
			Metrics   struct{ Visits, Visitors, Guests, Registrations, Staff, Rewards, Companies int }
			Series    []struct{ Visits int }
			Companies []struct{ Visits int }
		}
		if err := json.Unmarshal(raw, &data); err != nil {
			t.Fatal(err)
		}
		m := data.Metrics
		if m.Visits != tc.visits || m.Visitors != tc.visitors || m.Guests != tc.guests || m.Registrations != tc.registrations || m.Staff != tc.staff || m.Rewards != tc.rewards || m.Companies != tc.companies {
			t.Fatalf("company %s metrics %+v, want %+v", tc.company, m, tc)
		}
		sum, companySum := 0, 0
		for _, d := range data.Series {
			sum += d.Visits
		}
		for _, c := range data.Companies {
			companySum += c.Visits
		}
		if sum != m.Visits || companySum != m.Visits {
			t.Fatalf("series %d, companies %d, metric %d", sum, companySum, m.Visits)
		}
	}
	dashboardExec(t, db, `UPDATE companies SET deleted_at=now() WHERE id=$1`, dashboardOtherTenant)
	w := httptest.NewRecorder()
	(&api{db: db}).adminActivity(w, httptest.NewRequest("GET", "/?period=today", nil))
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("activity %d %s", w.Code, w.Body.String())
	}
	var result struct {
		Data struct {
			Metrics struct{ Visits, Companies int }
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Data.Metrics.Visits != 2 || result.Data.Metrics.Companies != 1 {
		t.Fatalf("deleted company included: %s", w.Body.String())
	}
}

func TestAdminDirectoryPostgres(t *testing.T) {
	db := adminActivityDB(t)
	adminActivityFixtures(t, db)
	a := &api{db: db}
	for _, tc := range []struct {
		query        string
		total, items int
	}{
		{"kind=guests", 2, 2}, {"kind=guests&limit=1&offset=1", 2, 1}, {"kind=guests&offset=100", 2, 0},
		{"kind=guests&q=Other", 1, 1}, {"kind=guests&q=%27%20OR%201%3D1", 0, 0},
		{"kind=guests&companyId=" + dashboardOtherTenant, 0, 0},
		{"kind=staff", 1, 1}, {"kind=staff&companyId=" + dashboardOtherTenant, 0, 0},
		{"kind=visits&period=today", 3, 3}, {"kind=visits&companyId=" + dashboardTenant + "&customerId=" + dashboardCustomer, 2, 2},
	} {
		w := httptest.NewRecorder()
		a.adminDirectory(w, httptest.NewRequest("GET", "/?"+tc.query, nil))
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", tc.query, w.Code, w.Body.String())
		}
		var body struct {
			Data struct {
				Total int
				Items []map[string]any
			}
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Data.Total != tc.total || len(body.Data.Items) != tc.items {
			t.Fatalf("%s: total %d items %d", tc.query, body.Data.Total, len(body.Data.Items))
		}
		for _, item := range body.Data.Items {
			for _, field := range []string{"password_hash", "passwordHash", "token", "qr_token"} {
				if _, ok := item[field]; ok {
					t.Fatalf("secret field %s", field)
				}
			}
		}
	}
	dashboardExec(t, db, `UPDATE customers SET deleted_at=now() WHERE id=$1`, dashboardCustomer)
	w := httptest.NewRecorder()
	a.adminDirectory(w, httptest.NewRequest("GET", "/?kind=guests", nil))
	var body struct{ Data struct{ Total int } }
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Data.Total != 1 {
		t.Fatal("deleted guest remains")
	}
	dashboardExec(t, db, `ALTER TABLE visits RENAME COLUMN company_id TO unavailable`)
	for _, handler := range []http.HandlerFunc{a.adminActivity, a.adminDirectory} {
		w := httptest.NewRecorder()
		handler(w, httptest.NewRequest("GET", "/?kind=visits", nil))
		if w.Code != 500 {
			t.Fatalf("failed query became data: %d", w.Code)
		}
	}
}

func TestAdminActivityRequiresSuperAdmin(t *testing.T) {
	a := &api{}
	for _, role := range []string{"company_owner", "employee", "customer", ""} {
		for _, handler := range []http.HandlerFunc{a.adminActivity, a.adminDirectory} {
			r := httptest.NewRequest("GET", "/api/v1/admin/activity", nil)
			r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Role: role}))
			w := httptest.NewRecorder()
			a.requireRoles(handler, "super_admin").ServeHTTP(w, r)
			if w.Code != 403 {
				t.Fatalf("%s got %d", role, w.Code)
			}
		}
	}
}

func TestAdminDirectoryMemberships(t *testing.T) {
	db := adminActivityDB(t)
	adminActivityFixtures(t, db)
	dashboardExec(t, db, `INSERT INTO company_memberships(company_id,user_id,role,status) SELECT $1,id,'manager','suspended' FROM users`, dashboardOtherTenant)
	dashboardExec(t, db, `INSERT INTO company_memberships(company_id,user_id,role,status) SELECT $1,id,'owner','active' FROM users`, dashboardTenant)
	w := httptest.NewRecorder()
	(&api{db: db}).adminDirectory(w, httptest.NewRequest("GET", "/?kind=staff&companyId="+dashboardOtherTenant, nil))
	var body struct {
		Data struct {
			Total int
			Items []struct{ Role, Status, CompanyID string }
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || body.Data.Total != 1 || body.Data.Items[0].Role != "manager" || body.Data.Items[0].Status != "blocked" || body.Data.Items[0].CompanyID != dashboardOtherTenant {
		t.Fatalf("membership ignored: %d %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	(&api{db: db}).adminActivity(w, httptest.NewRequest("GET", "/", nil))
	var summary struct {
		Data struct{ Metrics struct{ Staff int } }
	}
	if err := json.Unmarshal(w.Body.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || summary.Data.Metrics.Staff != 2 {
		t.Fatalf("membership duplicate/fallback error: %s", w.Body.String())
	}
}
