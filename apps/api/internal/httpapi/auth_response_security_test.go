package httpapi

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAuthRefreshResponseUsesCookiesWithoutExposingBearerTokens(t *testing.T) {
	a, user, company := authFixture(t)
	_, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	w := authCall(a.refresh, refreshInput{RefreshToken: refresh})
	if w.Code != 200 {
		t.Fatalf("refresh failed: %d %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "accessToken") || strings.Contains(w.Body.String(), "refreshToken") {
		t.Fatalf("refresh exposed bearer tokens: %s", w.Body.String())
	}
	var accessCookie, refreshCookie bool
	for _, cookie := range w.Result().Cookies() {
		accessCookie = accessCookie || cookie.Name == "tappix_access"
		refreshCookie = refreshCookie || cookie.Name == "tappix_refresh"
	}
	if !accessCookie || !refreshCookie {
		t.Fatal("refresh did not rotate HttpOnly session cookies")
	}
}

func TestJSONResponsesDefaultToPrivateNoStore(t *testing.T) {
	w := httptest.NewRecorder()
	write(w, 200, envelope{Success: true, Data: map[string]string{"name": "private fixture"}})
	if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("Cache-Control=%q", got)
	}
	var body envelope
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}

	w = httptest.NewRecorder()
	w.Header().Set("Cache-Control", "no-store")
	write(w, 200, envelope{Success: true})
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("existing stricter policy overwritten: %q", got)
	}
}
