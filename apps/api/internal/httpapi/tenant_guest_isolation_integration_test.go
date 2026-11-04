package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

type tenantGuestFixture struct {
	a                              *api
	h                              http.Handler
	companies, customers, branches [3]string
	owners, staff                  [3]string
}

// Dedicated opt-in, migrated schemas, and no background workers or real delivery.
func newTenantGuestFixture(t *testing.T) *tenantGuestFixture {
	t.Helper()
	dsn, addr := os.Getenv("TENANT_GUEST_TEST_DATABASE_URL"), os.Getenv("TENANT_GUEST_TEST_REDIS")
	if dsn == "" || addr == "" {
		t.Skip("requires disposable TENANT_GUEST_TEST_DATABASE_URL and TENANT_GUEST_TEST_REDIS")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ConnConfig.Database != "tenant_isolation_test" {
		t.Fatal("refusing fixture outside dedicated tenant_isolation_test database")
	}
	admin, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("tenant_guest_%d", time.Now().UnixNano())
	if _, err = admin.Exec(t.Context(), "CREATE SCHEMA "+schema); err != nil {
		admin.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
		admin.Close()
	})
	cfg = cfg.Copy()
	// Extension functions (for example pgcrypto.gen_random_bytes) live in
	// public, while every application table stays isolated in this schema.
	cfg.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	paths, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil || len(paths) == 0 {
		t.Fatalf("migrations: %v", err)
	}
	for _, path := range paths {
		sql, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(t.Context(), string(sql)); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
	}
	cache := redis.NewClient(&redis.Options{Addr: addr})
	t.Cleanup(func() { cache.Close() })
	f := &tenantGuestFixture{a: &api{db: db, redis: cache, jwtSecret: []byte("tenant-guest-fixture-only-secret")}}
	f.h = New(db, cache, string(f.a.jwtSecret))
	t.Setenv("UPLOAD_DIR", t.TempDir())
	t.Setenv("LOGIN_RATE_LIMIT", "1000")
	t.Setenv("LOOKUP_RATE_LIMIT", "1000")
	t.Setenv("PUBLIC_RATE_LIMIT", "1000")
	t.Setenv("TOTAL_RATE_LIMIT", "10000")
	for i := range f.companies {
		f.row(t, `INSERT INTO companies(name,slug,timezone) VALUES($1,$2,'UTC') RETURNING id`, &f.companies[i], fmt.Sprintf("Tenant %d", i), fmt.Sprintf("%s-%d", schema, i))
		f.row(t, `INSERT INTO branches(company_id,name,address) VALUES($1,$2,'Fixture') RETURNING id`, &f.branches[i], f.companies[i], fmt.Sprintf("Branch %d", i))
		f.row(t, `INSERT INTO customers(company_id,first_name,phone,email,total_points,total_visits) VALUES($1,$2,$3,'legacy@example.test',$4,$5) RETURNING id`, &f.customers[i], f.companies[i], fmt.Sprintf("Guest %d", i), fmt.Sprintf("+7700111000%d", i), (i+1)*111, i+1)
		for _, role := range []string{"owner", "staff"} {
			var id string
			apiRole := "company_owner"
			if role == "staff" {
				apiRole = "employee"
			}
			f.row(t, `INSERT INTO users(company_id,first_name,email,password_hash,role) VALUES($1,'Fixture',$2,'synthetic-unused-hash',$3) RETURNING id`, &id, f.companies[i], fmt.Sprintf("%s-%d@example.test", role, i), apiRole)
			f.exec(t, `INSERT INTO company_memberships(company_id,user_id,role) VALUES($1,$2,$3)`, f.companies[i], id, role)
			if role == "owner" {
				f.owners[i] = id
			} else {
				f.staff[i] = id
			}
		}
		f.exec(t, `INSERT INTO subscriptions(company_id,plan_code,status,amount) VALUES($1,'pro','active',0)`, f.companies[i])
		f.exec(t, `INSERT INTO company_modules(company_id,module_code,enabled) SELECT $1,code,true FROM modules`, f.companies[i])
		f.exec(t, `INSERT INTO visits(company_id,customer_id,branch_id,comment) VALUES($1,$2,$3,$4)`, f.companies[i], f.customers[i], f.branches[i], fmt.Sprintf("tenant-%d-history", i))
		f.exec(t, `INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description) VALUES($1,$2,'credit',$3,$3,$4)`, f.companies[i], f.customers[i], (i+1)*111, fmt.Sprintf("tenant-%d-history", i))
	}
	return f
}

func (f *tenantGuestFixture) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := f.a.db.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}
func (f *tenantGuestFixture) row(t *testing.T, sql string, dest *string, args ...any) {
	t.Helper()
	if err := f.a.db.QueryRow(t.Context(), sql, args...).Scan(dest); err != nil {
		t.Fatal(err)
	}
}
func (f *tenantGuestFixture) token(t *testing.T, user, company, role string, proof *guestWalletProof) string {
	t.Helper()
	r := httptest.NewRequest("POST", "/", nil)
	if proof != nil {
		r = withGuestWalletProof(r, proof.Provider, proof.Value)
	} else if role == "customer" {
		const fixtureHash = "fixture-pin-credential"
		f.exec(t, `UPDATE customers SET pin_hash=$3 WHERE company_id=$1 AND id=$2 AND coalesce(pin_hash,'')=''`, company, user, fixtureHash)
		var hash string
		if err := f.a.db.QueryRow(t.Context(), `SELECT pin_hash FROM customers WHERE company_id=$1 AND id=$2`, company, user).Scan(&hash); err != nil {
			t.Fatal(err)
		}
		r = r.WithContext(context.WithValue(r.Context(), authKey("credentialVersion"), customerPINCredentialVersion(hash)))
	}
	access, _, err := f.a.issueTokens(r, user, company, role)
	if err != nil {
		t.Fatal(err)
	}
	return access
}
func (f *tenantGuestFixture) call(method, path, token, card, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Tappix-Card", card)
	r.Header.Set("X-Company-ID", f.companies[1])
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	return w
}
func tenantGuestStatus(t *testing.T, w *httptest.ResponseRecorder, status int) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status %d, want %d: %s", w.Code, status, w.Body.String())
	}
}

func TestTenantGuestBusinessIsolation(t *testing.T) {
	f := newTenantGuestFixture(t)
	for _, role := range []string{"company_owner", "employee"} {
		t.Run(role, func(t *testing.T) {
			user := f.owners[0]
			if role == "employee" {
				user = f.staff[0]
			}
			token := f.token(t, user, f.companies[0], role, nil)
			for _, method := range []string{"GET", "PATCH", "DELETE"} {
				want := 404
				if role == "employee" {
					want = 403
				}
				w := f.call(method, "/api/v1/customers/"+f.customers[1], token, f.customers[1], `{"firstName":"Tampered","phone":"+77001110009"}`)
				tenantGuestStatus(t, w, want)
			}
			for _, body := range []string{fmt.Sprintf(`{"customerId":%q}`, f.customers[1]), `{"phone":"+77001110001"}`} {
				tenantGuestStatus(t, f.call("POST", "/api/v1/staff/customers/lookup", token, "", body), 404)
			}
			tenantGuestStatus(t, f.call("POST", "/api/v1/staff/customers/lookup", token, "", fmt.Sprintf(`{"customerId":%q}`, f.customers[0])), 200)
			for _, endpoint := range []string{"summary", "audience"} {
				want := 404
				if role == "employee" {
					want = 403
				}
				tenantGuestStatus(t, f.call("GET", "/api/v1/analytics/"+endpoint+"?branchId="+f.branches[1], token, "", ""), want)
				w := f.call("GET", "/api/v1/analytics/"+endpoint+"?companyId="+f.companies[1], token, f.customers[1], "")
				if role == "employee" {
					tenantGuestStatus(t, w, 403)
					continue
				}
				tenantGuestStatus(t, w, 200)
				if endpoint == "audience" {
					var response struct{ Data analyticsAudienceResponse }
					if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
						t.Fatal(err)
					}
					if len(response.Data.TopGuests) != 1 || response.Data.TopGuests[0].CustomerID != f.customers[0] {
						t.Fatalf("foreign audience: %s", w.Body.String())
					}
				} else {
					var response struct{ Data analyticsSummaryResponse }
					if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
						t.Fatal(err)
					}
					visits := response.Data.Metrics.Visits.Value
					if visits == nil || *visits != 1 {
						t.Fatalf("foreign visit totals: %s", w.Body.String())
					}
				}
			}
			w := f.call("GET", "/api/v1/customers?companyId="+f.companies[1], token, "", "")
			if role == "employee" {
				tenantGuestStatus(t, w, 403)
			} else {
				tenantGuestStatus(t, w, 200)
				if !strings.Contains(w.Body.String(), f.customers[0]) || strings.Contains(w.Body.String(), f.customers[1]) {
					t.Fatalf("foreign customer list: %s", w.Body.String())
				}
			}
		})
	}
	var name string
	f.row(t, `SELECT first_name FROM customers WHERE id=$1 AND deleted_at IS NULL`, &name, f.customers[1])
	if name != "Guest 1" {
		t.Fatal("foreign customer changed")
	}
}

func TestTenantGuestFileIsolation(t *testing.T) {
	f := newTenantGuestFixture(t)
	var document, asset, mislabeledPDF string
	for _, kind := range []string{"document", "asset", "logo"} {
		name := kind + ".fixture"
		if err := os.WriteFile(filepath.Join(os.Getenv("UPLOAD_DIR"), name), []byte("tenant-b-"+kind), 0600); err != nil {
			t.Fatal(err)
		}
		var id string
		contentType := "application/pdf"
		if kind == "asset" {
			contentType = "image/png"
		}
		f.row(t, `INSERT INTO files(company_id,kind,original_name,storage_name,content_type,size_bytes) VALUES($1,$2,$3,$3,$4,16) RETURNING id`, &id, f.companies[1], kind, name, contentType)
		if kind == "document" {
			document = id
		} else if kind == "asset" {
			asset = id
		} else {
			mislabeledPDF = id
		}
	}
	for _, role := range []string{"company_owner", "employee"} {
		user := f.owners[0]
		if role == "employee" {
			user = f.staff[0]
		}
		token := f.token(t, user, f.companies[0], role, nil)
		t.Run(role+" metadata and deletion", func(t *testing.T) {
			wantList, wantDelete := 200, 404
			if role == "employee" {
				wantList, wantDelete = 403, 403
			}
			w := f.call("GET", "/api/v1/files?companyId="+f.companies[1], token, "", "")
			tenantGuestStatus(t, w, wantList)
			if strings.Contains(w.Body.String(), document) {
				t.Fatal("foreign file metadata leaked")
			}
			tenantGuestStatus(t, f.call("DELETE", "/api/v1/files/"+document, token, "", ""), wantDelete)
		})
		t.Run(role+" document bytes", func(t *testing.T) {
			want := 404
			if role == "employee" {
				want = 403
			}
			tenantGuestStatus(t, f.call("GET", "/api/v1/public/files/"+document, token, "", ""), want)
		})
	}
	t.Run("anonymous document", func(t *testing.T) {
		tenantGuestStatus(t, f.call("GET", "/api/v1/public/files/"+document, "", "", ""), 401)
		tenantGuestStatus(t, f.call("GET", "/api/v1/public/files/"+mislabeledPDF, "", "", ""), 401)
		tenantGuestStatus(t, f.call("HEAD", "/api/v1/public/files/"+mislabeledPDF, "", "", ""), 401)
	})
	t.Run("own document and public asset", func(t *testing.T) {
		token := f.token(t, f.owners[1], f.companies[1], "company_owner", nil)
		w := f.call("GET", "/api/v1/public/files/"+document, token, "", "")
		tenantGuestStatus(t, w, 200)
		if w.Body.String() != "tenant-b-document" || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatal("document bytes or private caching incorrect")
		}
		r := httptest.NewRequest("GET", "/api/v1/public/files/"+document, nil)
		r.AddCookie(&http.Cookie{Name: "tappix_access", Value: token})
		w = httptest.NewRecorder()
		f.h.ServeHTTP(w, r)
		tenantGuestStatus(t, w, 200)
		if w.Body.String() != "tenant-b-document" {
			t.Fatal("browser cookie cannot open own document")
		}
		tenantGuestStatus(t, f.call("GET", "/api/v1/public/files/"+asset, "", "", ""), 200)
	})
}

func TestTenantGuestRecoveryRechecksIdentity(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,'verified@example.test')`, f.companies[0], f.customers[0])
	var slug string
	f.row(t, `SELECT slug FROM companies WHERE id=$1`, &slug, f.companies[0])
	oldSend := customerEmailSend
	t.Cleanup(func() { customerEmailSend = oldSend })
	code, sends := "", 0
	customerEmailSend = func(_ context.Context, _, _, body string) error {
		sends++
		code = regexp.MustCompile(`[0-9]{6}`).FindString(body)
		return nil
	}
	for _, change := range []string{"deleted company", "blocked company", "deleted customer", "replaced email"} {
		t.Run(change, func(t *testing.T) {
			f.exec(t, `UPDATE companies SET deleted_at=NULL,status='active' WHERE id=$1`, f.companies[0])
			f.exec(t, `UPDATE customers SET deleted_at=NULL WHERE id=$1`, f.customers[0])
			f.exec(t, `UPDATE customer_verified_emails SET email='verified@example.test' WHERE customer_id=$1`, f.customers[0])
			key := customerEmailKey("login", slug, "verified@example.test")
			if err := f.a.redis.Del(t.Context(), key, key+":cooldown").Err(); err != nil {
				t.Fatal(err)
			}
			request := fmt.Sprintf(`{"company":%q,"email":"verified@example.test"}`, slug)
			code = ""
			tenantGuestStatus(t, f.call("POST", "/api/v1/customer/email/login/request", "", "", request), 200)
			if code == "" {
				t.Fatal("missing stubbed code")
			}
			switch change {
			case "deleted company":
				f.exec(t, `UPDATE companies SET deleted_at=now() WHERE id=$1`, f.companies[0])
			case "blocked company":
				f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, f.companies[0])
			case "deleted customer":
				f.exec(t, `UPDATE customers SET deleted_at=now() WHERE id=$1`, f.customers[0])
			case "replaced email":
				f.exec(t, `UPDATE customer_verified_emails SET email='replacement@example.test' WHERE customer_id=$1`, f.customers[0])
			}
			w := f.call("POST", "/api/v1/customer/email/login/verify", "", "", fmt.Sprintf(`{"company":%q,"email":"verified@example.test","code":%q}`, slug, code))
			if w.Code != 401 || len(w.Result().Cookies()) != 0 {
				t.Errorf("stale recovery issued session: %d, cookies=%d", w.Code, len(w.Result().Cookies()))
			}
			if err := f.a.redis.Del(t.Context(), key+":cooldown").Err(); err != nil {
				t.Fatal(err)
			}
			before := sends
			tenantGuestStatus(t, f.call("POST", "/api/v1/customer/email/login/request", "", "", request), 200)
			if sends != before {
				t.Error("recovery sent to inactive or unlinked identity")
			}
		})
	}
}

func TestTenantGuestMulticardCannotBridgeChannels(t *testing.T) {
	f := newTenantGuestFixture(t)
	for i := range f.companies {
		email, telegram := "same@example.test", int64(123)
		if i == 0 {
			telegram = 456
		}
		if i == 2 {
			email = "other@example.test"
		}
		f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,$3)`, f.companies[i], f.customers[i], email)
		f.exec(t, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id) VALUES($1,$2,$3,$3)`, f.companies[i], f.customers[i], telegram)
	}
	for _, tc := range []struct {
		name                      string
		anchor, target, forbidden int
		proof                     *guestWalletProof
	}{
		{"email", 0, 1, 2, &guestWalletProof{"email", "same@example.test"}},
		{"telegram", 2, 1, 0, &guestWalletProof{"telegram", "123"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			token := f.token(t, f.customers[tc.anchor], f.companies[tc.anchor], "customer", tc.proof)
			for _, selected := range []string{"", f.customers[tc.target]} {
				w := f.call("GET", "/api/v1/customer/cards", token, selected, "")
				tenantGuestStatus(t, w, 200)
				var result struct {
					Data struct {
						Cards    []struct{ ID string }
						Verified bool
					}
				}
				if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				if len(result.Data.Cards) != 2 || !result.Data.Verified || strings.Contains(w.Body.String(), f.customers[tc.forbidden]) {
					t.Fatalf("identity bridge: %s", w.Body.String())
				}
			}
			w := f.call("GET", "/api/v1/customer/me", token, f.customers[tc.target], "")
			tenantGuestStatus(t, w, 200)
			var result struct {
				Data struct {
					ID     string
					Points int
				}
			}
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if result.Data.ID != f.customers[tc.target] || result.Data.Points != 222 {
				t.Fatalf("incorrect selected card: %s", w.Body.String())
			}
			w = f.call("GET", "/api/v1/customer/history", token, f.customers[tc.target], "")
			tenantGuestStatus(t, w, 200)
			if !strings.Contains(w.Body.String(), "tenant-1-history") || strings.Contains(w.Body.String(), fmt.Sprintf("tenant-%d-history", tc.anchor)) {
				t.Fatalf("incorrect selected history: %s", w.Body.String())
			}
			for _, target := range []string{f.customers[tc.forbidden], "invalid", "00000000-0000-0000-0000-000000000000"} {
				tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", token, target, ""), 403)
			}
			tenantGuestStatus(t, f.call("GET", "/api/v1/customers", token, f.customers[tc.target], ""), 403)
			f.exec(t, `UPDATE customers SET deleted_at=now() WHERE id=$1`, f.customers[tc.target])
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", token, f.customers[tc.target], ""), 403)
			f.exec(t, `UPDATE customers SET deleted_at=NULL WHERE id=$1`, f.customers[tc.target])
		})
	}
	token := f.token(t, f.customers[0], f.companies[0], "customer", nil)
	tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", token, f.customers[1], ""), 403)
	w := f.call("GET", "/api/v1/customer/cards?email=same@example.test&provider=email", token, "", "")
	tenantGuestStatus(t, w, 200)
	if strings.Contains(w.Body.String(), f.customers[1]) {
		t.Fatal("unverified session inherited profile links")
	}
}
