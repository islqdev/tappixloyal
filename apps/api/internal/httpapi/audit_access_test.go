package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCompanyAuditCookieAndRoleBoundary(t *testing.T) {
	a, user, company := authFixture(t)
	access, _, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	handler := a.authenticate(a.requireRoles(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if companyID(r) != company {
			t.Fatal("audit lost tenant binding")
		}
		w.WriteHeader(http.StatusNoContent)
	}), "company_owner"))
	for _, tc := range []struct {
		name, path, cookie string
		status             int
	}{
		{"owner", "/api/v1/company/audit", "tappix_access", 204},
		{"anonymous", "/api/v1/company/audit", "", 401},
		{"wrong cookie", "/api/v1/company/audit", "tappix_platform_access", 401},
		{"platform audit remains separate", "/api/v1/audit", "tappix_access", 401},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", tc.path, nil)
			if tc.cookie != "" {
				r.AddCookie(&http.Cookie{Name: tc.cookie, Value: access})
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("status %d; want %d", w.Code, tc.status)
			}
		})
	}
	if _, err = a.db.Exec(t.Context(), "UPDATE company_memberships SET role='staff' WHERE user_id=$1", user); err != nil {
		t.Fatal(err)
	}
	if code := authAccess(a, access, "/api/v1/company/audit", "company_owner"); code != 403 {
		t.Fatalf("staff audit access: %d", code)
	}
	if code := authAccess(a, access, "/api/v1/audit"); code != 403 {
		t.Fatalf("business bearer accessed platform audit: %d", code)
	}
}
