package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSensitiveActionsRejectInvalidReason(t *testing.T) {
	a := &api{}
	for _, tc := range []struct {
		name, field string
		body        map[string]any
		handler     http.HandlerFunc
	}{
		{"status", "reason", map[string]any{"status": "blocked"}, a.adminUpdateCompanyStatus},
		{"subscription", "reason", map[string]any{"plan": "Start", "status": "active"}, a.adminUpdateSubscription},
		{"plan", "reason", map[string]any{"name": "Start", "monthlyPrice": 100, "status": "active"}, a.adminUpdatePlan},
		{"bonus", "description", map[string]any{"operation": "credit", "amount": 10}, a.customerBonus},
		{"decision", "reason", map[string]any{"decision": "approved"}, a.decideOperationApproval},
	} {
		for _, reason := range []string{"<missing>", "", " \t\n ", "four", strings.Repeat("x", 501), strings.Repeat("я", 501)} {
			t.Run(tc.name+"/"+reason[:min(len(reason), 8)], func(t *testing.T) {
				// Any DB access means validation was bypassed; keep this a useful failure on old handlers.
				defer func() {
					if p := recover(); p != nil {
						t.Errorf("invalid reason reached database: %v", p)
					}
				}()
				tc.body[tc.field] = reason
				if reason == "<missing>" {
					delete(tc.body, tc.field)
				}
				body, _ := json.Marshal(tc.body)
				r := httptest.NewRequest("POST", "/", strings.NewReader(string(body)))
				r.SetPathValue("code", "starter")
				w := httptest.NewRecorder()
				tc.handler(w, r)
				if w.Code != 422 || !strings.Contains(w.Body.String(), "REASON_REQUIRED") {
					t.Fatalf("got %d %s", w.Code, w.Body.String())
				}
			})
		}
	}
}

func TestSensitiveReasonTrimmedUnicodeBounds(t *testing.T) {
	for _, value := range []string{"  valid\n", "  причина  ", strings.Repeat("я", 500), strings.Repeat("😀", 500)} {
		reason := value
		if !validateSensitiveReason(httptest.NewRecorder(), &reason) || reason != strings.TrimSpace(value) {
			t.Fatalf("valid trimmed reason rejected, length %d", len([]rune(value)))
		}
	}
}

func TestSensitiveActionsPreserveRoleAndCSRFGates(t *testing.T) {
	a := &api{}
	for _, role := range []string{"company_owner", "employee", "customer", ""} {
		for _, handler := range []http.HandlerFunc{a.adminUpdateCompanyStatus, a.adminUpdateSubscription, a.adminUpdatePlan} {
			r := httptest.NewRequest("PATCH", "/api/v1/admin/plans/starter", nil)
			r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Role: role}))
			w := httptest.NewRecorder()
			a.requireRoles(handler, "super_admin").ServeHTTP(w, r)
			if w.Code != 403 {
				t.Fatalf("role %s bypassed admin gate: %d", role, w.Code)
			}
		}
	}
	for _, path := range []string{"/api/v1/admin/companies/test/status", "/api/v1/admin/companies/test/subscription", "/api/v1/admin/plans/starter", "/api/v1/customers/test/bonus", "/api/v1/operation-approvals/test/decision"} {
		r := httptest.NewRequest("POST", path, strings.NewReader(`{}`))
		prefix := "tappix"
		if strings.HasPrefix(path, "/api/v1/admin/") {
			prefix = "tappix_platform"
		}
		r.AddCookie(&http.Cookie{Name: prefix + "_access", Value: "session"})
		w := httptest.NewRecorder()
		guarded := csrfProtection(a.authenticate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Fatal("unauthenticated request reached handler") })))
		guarded.ServeHTTP(w, r)
		if w.Code != 403 || !strings.Contains(w.Body.String(), "CSRF") {
			t.Fatalf("CSRF gate %s: %d %s", path, w.Code, w.Body.String())
		}
		w = httptest.NewRecorder()
		guarded.ServeHTTP(w, httptest.NewRequest("POST", path, strings.NewReader(`{}`)))
		if w.Code != 401 {
			t.Fatalf("unauthenticated %s: %d %s", path, w.Code, w.Body.String())
		}
	}
}

func TestSensitiveAuditRequiresSessionActor(t *testing.T) {
	r := httptest.NewRequest("POST", "/", nil)
	r.Header.Set("X-Actor-ID", sensitiveActor)
	if err := appendSensitiveAudit(r, nil, sensitiveCompany, "test", "company", sensitiveCompany, "Valid reason", nil, map[string]any{}); err == nil {
		t.Fatal("header was accepted as session actor")
	}
}
