package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCSRFProtectionForCookieAuthenticatedMutation(t *testing.T) {
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	handler := csrfProtection(next)

	request := httptest.NewRequest(http.MethodPatch, "/api/v1/customer/me", nil)
	request.AddCookie(&http.Cookie{Name: "tappix_guest_access", Value: "session"})
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("mutation without CSRF token returned %d, want 403", recorder.Code)
	}

	request = httptest.NewRequest(http.MethodPatch, "/api/v1/customer/me", nil)
	request.AddCookie(&http.Cookie{Name: "tappix_guest_access", Value: "session"})
	request.AddCookie(&http.Cookie{Name: "tappix_guest_csrf", Value: "safe-token"})
	request.Header.Set("X-CSRF-Token", "safe-token")
	recorder = httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("mutation with matching CSRF token returned %d, want 204", recorder.Code)
	}
}

func TestSessionCookiePrefixSeparatesAudiences(t *testing.T) {
	tests := map[string]string{
		"owner":       "tappix",
		"staff":       "tappix",
		"super_admin": "tappix_platform",
		"platform":    "tappix_platform",
		"customer":    "tappix_guest",
		"guest":       "tappix_guest",
	}
	for role, want := range tests {
		if got := sessionCookiePrefix(role); got != want {
			t.Fatalf("sessionCookiePrefix(%q) = %q, want %q", role, got, want)
		}
	}
}

func TestCSRFHeaderCannotBypassCookieProtection(t *testing.T) {
	for _, path := range []string{"/api/v1/customer/me", "/api/v1/admin/companies", "/api/v1/auth/refresh"} {
		for _, header := range []string{"Basic ignored", "Bearer arbitrary", "anything"} {
			r := httptest.NewRequest("POST", path, nil)
			r.Header.Set("Authorization", header)
			for _, cookie := range []string{"tappix_guest_access", "tappix_platform_access", "tappix_refresh"} {
				r.AddCookie(&http.Cookie{Name: cookie, Value: "cookie-session"})
			}
			w := httptest.NewRecorder()
			csrfProtection(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })).ServeHTTP(w, r)
			if w.Code != 403 {
				t.Errorf("%s with %s bypassed CSRF: %d", path, header, w.Code)
			}
		}
	}
	r := httptest.NewRequest("POST", "/api/v1/customers", nil)
	r.Header.Set("Authorization", "Bearer api-client")
	w := httptest.NewRecorder()
	csrfProtection(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })).ServeHTTP(w, r)
	if w.Code != 204 {
		t.Fatal("cookie-free API client must remain supported")
	}
}

func TestStaffCannotReachOwnerRoutes(t *testing.T) {
	for _, role := range []string{"employee", "customer", "super_admin"} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/owner-only", nil)
		req = req.WithContext(context.WithValue(req.Context(), identityKey, tokenClaims{Role: role}))
		res := httptest.NewRecorder()
		a := &api{}
		a.requireRoles(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		}), "company_owner").ServeHTTP(res, req)
		if role == "super_admin" {
			if res.Code != http.StatusForbidden {
				t.Fatalf("super admin unexpectedly passed company owner guard: %d", res.Code)
			}
			continue
		}
		if res.Code != http.StatusForbidden {
			t.Fatalf("role %s passed owner guard: %d", role, res.Code)
		}
	}
}

func TestGuestSessionCookiesAreHttpOnlyAndScoped(t *testing.T) {
	t.Setenv("COOKIE_SECURE", "true")
	recorder := httptest.NewRecorder()
	(&api{}).setSessionCookies(recorder, "access", "refresh", "customer")
	cookies := recorder.Result().Cookies()
	if len(cookies) != 3 {
		t.Fatalf("got %d cookies, want 3", len(cookies))
	}
	byName := map[string]*http.Cookie{}
	for _, cookie := range cookies {
		byName[cookie.Name] = cookie
		if !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode || (cookie.Name != "tappix_guest_csrf" && !cookie.HttpOnly) {
			t.Fatalf("cookie %s is missing security attributes", cookie.Name)
		}
	}
	if byName["tappix_guest_access"].Path != "/" {
		t.Fatal("guest access cookie has unexpected path")
	}
	if byName["tappix_guest_refresh"].Path != "/api/v1/auth" || byName["tappix_guest_refresh"].MaxAge != 90*24*60*60 {
		t.Fatal("guest refresh cookie has unexpected scope or lifetime")
	}
	if byName["tappix_guest_csrf"].HttpOnly || byName["tappix_guest_csrf"].Path != "/" {
		t.Fatal("guest CSRF cookie must be readable by the frontend and available on all routes")
	}
}

func TestProductionCookiesCannotDisableSecure(t *testing.T) {
	for _, setting := range []string{"", "false", "true"} {
		t.Run(setting, func(t *testing.T) {
			t.Setenv("APP_ENV", "production")
			t.Setenv("COOKIE_SECURE", setting)
			for _, role := range []string{"company_owner", "employee", "customer", "super_admin"} {
				w := httptest.NewRecorder()
				(&api{}).setSessionCookies(w, "test-access", "test-refresh", role)
				for _, cookie := range w.Result().Cookies() {
					if !cookie.Secure {
						t.Fatalf("production cookie %s is not Secure", cookie.Name)
					}
				}
			}
		})
	}
}
