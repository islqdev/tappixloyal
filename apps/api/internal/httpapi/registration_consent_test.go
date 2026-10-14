package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRegistrationRejectsInvalidConsentBeforeDatabase(t *testing.T) {
	for _, tc := range []struct {
		name, env, body string
		status          int
	}{
		{"production draft", "production", `{"consent":true,"termsAccepted":true,"legalVersion":"2026-09-14-draft-1"}`, 503},
		{"missing terms", "development", `{"consent":true,"legalVersion":"2026-09-14-draft-1"}`, 422},
		{"missing consent", "development", `{"termsAccepted":true,"legalVersion":"2026-09-14-draft-1"}`, 422},
		{"stale version", "development", `{"consent":true,"termsAccepted":true,"legalVersion":"old"}`, 409},
		{"missing version", "development", `{"consent":true,"termsAccepted":true}`, 409},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("APP_ENV", tc.env)
			w := httptest.NewRecorder()
			(&api{}).customerRegister(w, httptest.NewRequest(http.MethodPost, "/customer/register", strings.NewReader(tc.body)))
			if w.Code != tc.status {
				t.Fatalf("status %d, want %d: %s", w.Code, tc.status, w.Body.String())
			}
		})
	}
}
