package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTelegramWalletMissingStorageDoesNotPanic(t *testing.T) {
	url, err := (&api{}).telegramWalletURL(context.Background(), "company", "customer", 42)
	if err == nil || url != "" {
		t.Fatal("missing storage must fail without issuing a link")
	}
}

func TestTelegramWalletButtonRejectsLocalURLs(t *testing.T) {
	for _, raw := range []string{"http://localhost:8088", "http://127.0.0.1:8088", "http://192.168.1.1", "http://web:3000", "https://demo.local", "file:///tmp/card"} {
		if telegramWalletPublicURL(raw) {
			t.Errorf("local URL allowed: %s", raw)
		}
	}
	if !telegramWalletPublicURL("https://cards.example.com") {
		t.Fatal("public URL rejected")
	}
}

func TestTelegramWalletRejectsCustomerCodeAsLogin(t *testing.T) {
	for _, token := range []string{"123456", "", "tappix:customer:company:id"} {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/customer/telegram/exchange", strings.NewReader(`{"token":"`+token+`"}`))
		w := httptest.NewRecorder()
		(&api{}).telegramWalletExchange(w, r)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("invalid token accepted: %d", w.Code)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("response can be cached")
		}
	}
}
