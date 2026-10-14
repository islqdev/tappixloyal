package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAdminCompanyOverviewInvalidID(t *testing.T) {
	for _, id := range []string{"", "bad", "91000000000000000000000000000001", "91000000x0000x0000x0000x000000000001", "' OR true--"} {
		r := httptest.NewRequest("GET", "/", nil)
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		(&api{}).adminCompanyOverview(w, r)
		if w.Code != 422 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("id %q: %d %s", id, w.Code, w.Body.String())
		}
	}
}

func TestAdminAttentionInvalidPage(t *testing.T) {
	for _, query := range []string{"limit=0", "limit=501", "limit=x", "offset=-1", "offset=1000001", "reason=missing", "q=" + strings.Repeat("a", 161)} {
		w := httptest.NewRecorder()
		(&api{}).adminAttention(w, httptest.NewRequest("GET", "/?"+query, nil))
		if w.Code != 422 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: %d %s", query, w.Code, w.Body.String())
		}
	}
}

func TestAdminCompanyOverviewRequiresSuperAdmin(t *testing.T) {
	a := &api{}
	for _, role := range []string{"company_owner", "employee", "customer", ""} {
		for _, handler := range []http.HandlerFunc{a.adminAttention, a.adminCompanyOverview} {
			r := httptest.NewRequest("GET", "/", nil)
			r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Role: role}))
			w := httptest.NewRecorder()
			a.requireRoles(handler, "super_admin").ServeHTTP(w, r)
			if w.Code != 403 {
				t.Fatalf("role %q: %d", role, w.Code)
			}
		}
	}
}
