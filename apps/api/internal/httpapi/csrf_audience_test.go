package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCSRFAudienceMatchesAuthentication(t *testing.T) {
	type routeCase struct {
		name   string
		method string
		path   string
		prefix string
	}
	routes := []routeCase{
		{"business", http.MethodPost, "/api/v1/customers", "tappix"},
		{"business_guest_query", http.MethodPost, "/api/v1/customers?aud=guest", "tappix"},
		{"business_customer_query", http.MethodPatch, "/api/v1/customers/id?aud=customer", "tappix"},
		{"business_platform_query", http.MethodPatch, "/api/v1/modules/crm?aud=platform", "tappix_platform"},
		{"business_unknown_query", http.MethodDelete, "/api/v1/customers/id?aud=unknown", "tappix"},
		{"mfa_guest_query", http.MethodPost, "/api/v1/auth/mfa/disable?aud=guest", "tappix"},
		{"sessions_guest_query", http.MethodDelete, "/api/v1/auth/sessions/id?aud=guest", "tappix"},
		{"admin", http.MethodPost, "/api/v1/admin/support-sessions", "tappix_platform"},
		{"admin_guest_query", http.MethodDelete, "/api/v1/admin/support-sessions/id?aud=guest", "tappix_platform"},
		{"admin_business_query", http.MethodPost, "/api/v1/admin/support-sessions?aud=business", "tappix_platform"},
		{"audit", http.MethodPost, "/api/v1/audit", "tappix_platform"},
		{"audit_guest_query", http.MethodPost, "/api/v1/audit?aud=guest", "tappix_platform"},
		{"guest", http.MethodPatch, "/api/v1/customer/me", "tappix_guest"},
		{"guest_business_query", http.MethodPatch, "/api/v1/customer/me?aud=business", "tappix_guest"},
		{"guest_platform_query", http.MethodPatch, "/api/v1/customer/me?aud=platform", "tappix_platform"},
	}
	// Refresh and logout select cookies directly, including the role aliases
	// supported by sessionCookiePrefix; other auth routes use authenticate.
	for _, endpoint := range []string{"refresh", "logout"} {
		for _, audience := range []struct {
			query  string
			prefix string
		}{
			{"", "tappix"},
			{"business", "tappix"},
			{"guest", "tappix_guest"},
			{"customer", "tappix_guest"},
			{"platform", "tappix_platform"},
			{"super_admin", "tappix_platform"},
			{"unknown", "tappix"},
		} {
			routes = append(routes, routeCase{
				endpoint + "_" + audience.query,
				http.MethodPost,
				"/api/v1/auth/" + endpoint + "?aud=" + audience.query,
				audience.prefix,
			})
		}
	}

	for _, route := range routes {
		t.Run(route.name, func(t *testing.T) {
			for _, sessionKind := range []string{"access", "refresh"} {
				t.Run(sessionKind, func(t *testing.T) {
					for _, state := range []string{"missing_cookie", "missing_header", "mismatch", "matching", "other_audience"} {
						t.Run(state, func(t *testing.T) {
							request := httptest.NewRequest(route.method, route.path, nil)
							request.AddCookie(&http.Cookie{Name: route.prefix + "_" + sessionKind, Value: "test-session"})
							if state != "missing_cookie" {
								request.AddCookie(&http.Cookie{Name: route.prefix + "_csrf", Value: "test-csrf"})
							}
							if state != "missing_header" {
								request.Header.Set("X-CSRF-Token", "test-csrf")
							}
							if state == "mismatch" {
								request.Header.Set("X-CSRF-Token", "wrong-csrf")
							}
							if state == "other_audience" {
								for _, prefix := range []string{"tappix", "tappix_guest", "tappix_platform"} {
									if prefix != route.prefix {
										request.AddCookie(&http.Cookie{Name: prefix + "_" + sessionKind, Value: "other-session"})
										request.AddCookie(&http.Cookie{Name: prefix + "_csrf", Value: "other-csrf"})
									}
								}
								request.Header.Set("X-CSRF-Token", "other-csrf")
							}
							called := false
							handler := csrfProtection(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
								called = true
								w.WriteHeader(http.StatusNoContent)
							}))
							recorder := httptest.NewRecorder()
							handler.ServeHTTP(recorder, request)
							want := http.StatusForbidden
							if state == "matching" {
								want = http.StatusNoContent
							}
							if recorder.Code != want {
								t.Fatalf("status = %d, want %d", recorder.Code, want)
							}
							if called != (want == http.StatusNoContent) {
								t.Fatalf("next handler called = %v, want %v", called, want == http.StatusNoContent)
							}
							if want == http.StatusForbidden {
								var response envelope
								if err := json.NewDecoder(recorder.Body).Decode(&response); err != nil {
									t.Fatalf("decode error response: %v", err)
								}
								if response.Error == nil || response.Error.Code != "CSRF_INVALID" {
									t.Fatal("rejected request must report CSRF_INVALID")
								}
							}
						})
					}
				})
			}
		})
	}
}

func TestCSRFAudiencePreservesExemptRequests(t *testing.T) {
	for _, tc := range []struct {
		name    string
		method  string
		path    string
		cookies bool
	}{
		{"get", http.MethodGet, "/api/v1/customers?aud=guest", true},
		{"head", http.MethodHead, "/api/v1/customers?aud=guest", true},
		{"options", http.MethodOptions, "/api/v1/customers?aud=guest", true},
		{"login", http.MethodPost, "/api/v1/auth/login", true},
		{"guest_login", http.MethodPost, "/api/v1/customer/login", true},
		{"public", http.MethodPost, "/api/v1/public/sites/test/bookings", true},
		{"integration", http.MethodPost, "/api/v1/integrations/transactions", true},
		{"business_bearer", http.MethodPost, "/api/v1/customers?aud=guest", false},
		{"platform_bearer", http.MethodPost, "/api/v1/admin/support-sessions?aud=guest", false},
		{"guest_bearer", http.MethodPatch, "/api/v1/customer/me", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(tc.method, tc.path, nil)
			if tc.cookies {
				for _, prefix := range []string{"tappix", "tappix_guest", "tappix_platform"} {
					request.AddCookie(&http.Cookie{Name: prefix + "_access", Value: "test-session"})
				}
			} else {
				request.Header.Set("Authorization", "Bearer test-api-client")
			}
			recorder := httptest.NewRecorder()
			csrfProtection(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			})).ServeHTTP(recorder, request)
			if recorder.Code != http.StatusNoContent {
				t.Fatalf("status = %d, want 204", recorder.Code)
			}
		})
	}
}
