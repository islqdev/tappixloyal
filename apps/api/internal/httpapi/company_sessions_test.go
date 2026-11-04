package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCompanyBlockPermanentlyRevokesSessions(t *testing.T) {
	for _, blockedStatus := range []string{"blocked", "archived"} {
		t.Run(blockedStatus, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			var admin string
			f.row(t, `INSERT INTO users(first_name,email,password_hash,role,mfa_enabled) VALUES('Admin','admin@example.test','fixture','super_admin',true) RETURNING id`, &admin)
			adminToken := f.token(t, admin, "", "super_admin", nil)
			other := f.token(t, f.owners[1], f.companies[1], "company_owner", nil)
			for i := 0; i < 2; i++ {
				f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,'same@example.test')`, f.companies[i], f.customers[i])
			}
			wallet := f.token(t, f.customers[1], f.companies[1], "customer", &guestWalletProof{Provider: "email", Value: "same@example.test"})
			type pair struct{ access, refresh, path string }
			var sessions []pair
			for _, tc := range []struct{ user, role, path string }{
				{f.owners[0], "company_owner", "/api/v1/customers"},
				{f.staff[0], "employee", "/api/v1/customers"},
				{f.customers[0], "customer", "/api/v1/customer/me"},
			} {
				request := httptest.NewRequest("POST", "/", nil)
				if tc.role == "customer" {
					const pinHash = "company-session-fixture-pin"
					f.exec(t, `UPDATE customers SET pin_hash=$3 WHERE company_id=$1 AND id=$2`, f.companies[0], tc.user, pinHash)
					request = request.WithContext(context.WithValue(request.Context(), authKey("credentialVersion"), customerPINCredentialVersion(pinHash)))
				}
				a, r, err := f.a.issueTokens(request, tc.user, f.companies[0], tc.role)
				if err != nil {
					t.Fatal(err)
				}
				sessions = append(sessions, pair{a, r, tc.path})
			}
			support := f.call("POST", "/api/v1/admin/support-sessions", adminToken, "", fmt.Sprintf(`{"companyId":%q,"reason":"Security regression test"}`, f.companies[0]))
			tenantGuestStatus(t, support, 201)
			var supportBody struct {
				Data map[string]any `json:"data"`
			}
			if err := json.Unmarshal(support.Body.Bytes(), &supportBody); err != nil {
				t.Fatal(err)
			}
			if _, exposed := supportBody.Data["accessToken"]; exposed {
				t.Fatal("support access token exposed to JavaScript")
			}
			var supportAccess string
			for _, cookie := range support.Result().Cookies() {
				if cookie.Name == "tappix_access" && cookie.HttpOnly {
					supportAccess = cookie.Value
				}
			}
			if supportAccess == "" {
				t.Fatal("support access token was not set in an HttpOnly cookie")
			}
			for _, status := range []string{blockedStatus, "active"} {
				w := f.call("PATCH", "/api/v1/admin/companies/"+f.companies[0]+"/status", adminToken, "", fmt.Sprintf(`{"status":%q,"reason":"Security regression test"}`, status))
				tenantGuestStatus(t, w, 200)
				for _, s := range sessions {
					if code := authAccess(f.a, s.access, s.path); code != 401 {
						t.Errorf("%s access after %s: %d", s.path, status, code)
					}
					if code := authCall(f.a.refresh, refreshInput{RefreshToken: s.refresh}).Code; code != 401 {
						t.Errorf("refresh after %s: %d", status, code)
					}
				}
				if w := f.call("GET", "/api/v1/customer/me", wallet, f.customers[0], ""); w.Code != 403 {
					t.Errorf("wallet target after %s: %d", status, w.Code)
				}
				if code := authAccess(f.a, supportAccess, "/api/v1/customers"); code == 204 {
					t.Errorf("support survived %s", status)
				}
			}
			if code := authAccess(f.a, other, "/api/v1/customers"); code != 204 {
				t.Fatalf("unrelated company affected: %d", code)
			}
			cards := f.call("GET", "/api/v1/customer/cards", wallet, "", "")
			tenantGuestStatus(t, cards, 200)
			if strings.Contains(cards.Body.String(), f.customers[0]) {
				t.Error("revoked wallet card is listed")
			}
			fresh := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
			if code := authAccess(f.a, fresh, "/api/v1/customers"); code != 204 {
				t.Fatalf("fresh login rejected: %d", code)
			}
		})
	}
}

func TestCompanySessionEpochIsDurableAndTransactional(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	tx, err := f.a.db.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), `UPDATE companies SET status='blocked' WHERE id=$1`, f.companies[0]); err != nil {
		t.Fatal(err)
	}
	if err = tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	if code := authAccess(f.a, token, "/api/v1/customers"); code != 204 {
		t.Fatal("rolled back block revoked session")
	}
	f.exec(t, `UPDATE companies SET deleted_at=now() WHERE id=$1`, f.companies[0])
	f.exec(t, `UPDATE companies SET deleted_at=NULL,auth_epoch=0 WHERE id=$1`, f.companies[0])
	if code := authAccess(f.a, token, "/api/v1/customers"); code != 401 {
		t.Fatal("undelete or epoch reset revived session")
	}
}
