package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCompanyCreationDefaultsToSevenDayTrial(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("PAID_EGRESS_ENABLED", "false")
	tests := []struct {
		name, slug, body string
		handler          http.HandlerFunc
	}{
		{"simple", "week-simple", `{"name":"Week trial","slug":"week-simple","ownerFirstName":"Test","ownerEmail":"week-simple@example.test","password":"fixture-password-only"}`, f.a.adminCreateCompany},
		{"wizard-default", "week-wizard", `{"company":{"name":"Week trial","slug":"week-wizard","category":"cafe"},"owner":{"firstName":"Test","email":"week-wizard@example.test","temporaryPassword":"fixture-password-only"},"subscription":{"plan":"starter","status":"trial"},"modules":["loyalty"]}`, f.a.adminProvisionCompany},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			start := time.Now()
			r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tt.body))
			r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Subject: f.owners[0], Role: "super_admin"}))
			w := httptest.NewRecorder()
			tt.handler(w, r)
			if w.Code != http.StatusCreated {
				t.Fatalf("create: %d %s", w.Code, w.Body.String())
			}
			var ends time.Time
			var company string
			var amount float64
			if err := f.a.db.QueryRow(t.Context(), `SELECT c.id,s.current_period_ends_at,s.amount FROM companies c JOIN subscriptions s ON s.company_id=c.id WHERE c.slug=$1`, tt.slug).Scan(&company, &ends, &amount); err != nil {
				t.Fatal(err)
			}
			if amount != 0 {
				t.Fatalf("trial amount = %v, want 0", amount)
			}
			if ends.Before(start.Add(7*24*time.Hour)) || ends.After(time.Now().Add(7*24*time.Hour)) {
				t.Fatalf("trial ends %s, expected seven days from creation", ends)
			}
			check := func(method string, want int) {
				t.Helper()
				req := httptest.NewRequest(method, "/api/v1/customers", nil)
				req = req.WithContext(context.WithValue(req.Context(), identityKey, tokenClaims{CompanyID: company, Role: "company_owner"}))
				rec := httptest.NewRecorder()
				f.a.requireWritableSubscription(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.WriteHeader(http.StatusOK)
				})).ServeHTTP(rec, req)
				if rec.Code != want {
					t.Fatalf("%s status = %d, want %d", method, rec.Code, want)
				}
			}
			check(http.MethodPost, http.StatusOK)
			f.exec(t, `UPDATE subscriptions SET current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, company)
			check(http.MethodPost, http.StatusPaymentRequired)
			check(http.MethodGet, http.StatusOK)
		})
	}
}

func TestAssigningTrialWithoutEndDateExpiresInSevenDays(t *testing.T) {
	f := newTenantGuestFixture(t)
	start := time.Now()
	r := httptest.NewRequest(http.MethodPatch, "/", strings.NewReader(`{"plan":"Start","status":"trial","reason":"Start a seven day evaluation"}`))
	r.SetPathValue("id", f.companies[0])
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Subject: f.owners[0], Role: "super_admin"}))
	w := httptest.NewRecorder()
	f.a.adminUpdateSubscription(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("assign trial: %d %s", w.Code, w.Body.String())
	}
	var ends *time.Time
	var amount float64
	if err := f.a.db.QueryRow(t.Context(), `SELECT current_period_ends_at,amount FROM subscriptions WHERE company_id=$1 AND status='trial'`, f.companies[0]).Scan(&ends, &amount); err != nil {
		t.Fatal(err)
	}
	if ends == nil || ends.Before(start.Add(7*24*time.Hour)) || ends.After(time.Now().Add(7*24*time.Hour)) {
		t.Fatalf("trial ends %v, expected seven days from assignment", ends)
	}
	if amount != 0 {
		t.Fatalf("trial amount = %v, want 0", amount)
	}
}

func TestCompanyProvisioningAndTrialRequirePlatformAdmin(t *testing.T) {
	f := newTenantGuestFixture(t)
	for _, actor := range []struct{ name, token string }{
		{"anonymous", ""},
		{"owner", f.token(t, f.owners[0], f.companies[0], "company_owner", nil)},
		{"employee", f.token(t, f.staff[0], f.companies[0], "employee", nil)},
		{"guest", f.token(t, f.customers[0], f.companies[0], "customer", nil)},
	} {
		for _, route := range []struct{ method, path string }{
			{http.MethodPost, "/api/v1/admin/companies"},
			{http.MethodPost, "/api/v1/admin/companies/provision"},
			{http.MethodPatch, "/api/v1/admin/companies/" + f.companies[0] + "/subscription"},
		} {
			t.Run(actor.name+route.path, func(t *testing.T) {
				w := f.call(route.method, route.path, actor.token, "", `{"plan":"Start","status":"trial","reason":"unauthorized trial attempt"}`)
				want := http.StatusForbidden
				if actor.token == "" {
					want = http.StatusUnauthorized
				}
				tenantGuestStatus(t, w, want)
			})
		}
	}
}
