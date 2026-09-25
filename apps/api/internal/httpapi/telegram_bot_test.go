package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTelegramPhoneMatchesOwnContact(t *testing.T) {
	for _, tc := range []struct {
		input string
		want  string
	}{
		{"+7 700 123-45-67", "77001234567"},
		{"8 (700) 123 45 67", "77001234567"},
		{"+1 202 555 0100", "12025550100"},
	} {
		if got := telegramPhone(tc.input); got != tc.want {
			t.Errorf("telegramPhone(%q) = %q, want %q", tc.input, got, tc.want)
		}
	}
}

func TestCustomerOTPDoesNotExposeDevelopmentCodeWithoutTelegram(t *testing.T) {
	t.Setenv("TELEGRAM_BOT_TOKEN", "")
	a := &api{otpDevMode: true}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/customer/otp/request", strings.NewReader(`{"company":"dentline","phone":"+77001234567"}`))
	w := httptest.NewRecorder()
	a.customerOTPRequest(w, r)
	if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), "devCode") {
		t.Fatalf("expected closed Telegram-only login, got %d: %s", w.Code, w.Body.String())
	}
}

func TestTelegramPollingDoesNotEnableWebhookWithoutSecret(t *testing.T) {
	t.Setenv("TELEGRAM_BOT_TOKEN", "test-token")
	t.Setenv("TELEGRAM_BOT_USERNAME", "TappixCardsBot")
	t.Setenv("TELEGRAM_DELIVERY_MODE", "polling")
	t.Setenv("TELEGRAM_WEBHOOK_SECRET", "")
	if !telegramConfigured() {
		t.Fatal("polling should not require a webhook secret")
	}
	a := &api{}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/telegram/webhook", strings.NewReader(`{}`))
	rec := httptest.NewRecorder()
	a.telegramWebhook(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("unprotected webhook accepted request: %d", rec.Code)
	}
}

func TestTelegramLinkTokenIsDeepLinkSafeAndRandom(t *testing.T) {
	first, firstHash, err := newTelegramLinkToken()
	if err != nil {
		t.Fatal(err)
	}
	second, secondHash, err := newTelegramLinkToken()
	if err != nil {
		t.Fatal(err)
	}
	if len(first) > 64 || !strings.HasPrefix(first, "link_") || first == second || firstHash == secondHash || strings.Contains(firstHash, first) {
		t.Fatalf("unsafe or repeated Telegram link token")
	}
}

func TestTelegramSendMessageUsesBotAPI(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/botsecret/sendMessage" || r.Method != http.MethodPost {
			t.Errorf("unexpected Telegram request: %s %s", r.Method, r.URL.Path)
		}
		var body struct {
			ChatID int64  `json:"chat_id"`
			Text   string `json:"text"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.ChatID != 42 || body.Text != "Проверка" {
			t.Errorf("unexpected message: %+v", body)
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":{}}`))
	}))
	defer server.Close()
	if err := telegramSendMessage(context.Background(), server.URL, "secret", 42, "Проверка", nil); err != nil {
		t.Fatal(err)
	}
}

func TestTelegramSendFailureDoesNotExposeToken(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(403)
		_, _ = w.Write([]byte(`{"ok":false,"error_code":403,"description":"bad token"}`))
	}))
	defer server.Close()
	err := telegramSendMessage(context.Background(), server.URL, "private-token", 42, "Проверка", nil)
	if err == nil || strings.Contains(err.Error(), "private-token") {
		t.Fatalf("Telegram error leaked token: %v", err)
	}
}

func TestTelegramFetchUpdatesUsesOffsetAndDoesNotExposeToken(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/botsecret/getUpdates" {
			t.Errorf("unexpected polling request: %s %s", r.Method, r.URL.Path)
		}
		var body struct {
			Offset         int64    `json:"offset"`
			Timeout        int      `json:"timeout"`
			AllowedUpdates []string `json:"allowed_updates"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body.Offset != 42 || body.Timeout != 25 || len(body.AllowedUpdates) != 2 {
			t.Errorf("unexpected polling options: %+v", body)
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":[{"update_id":42,"message":{"chat":{"id":7,"type":"private"},"from":{"id":7},"text":"/card"}}]}`))
	}))
	defer server.Close()
	updates, err := telegramFetchUpdates(context.Background(), server.Client(), server.URL, "secret", 42)
	if err != nil || len(updates) != 1 || updates[0].UpdateID != 42 {
		t.Fatalf("polling failed: updates=%+v err=%v", updates, err)
	}
	_, err = telegramFetchUpdates(context.Background(), server.Client(), "http://127.0.0.1:1", "private-token", 0)
	if err == nil || strings.Contains(err.Error(), "private-token") {
		t.Fatalf("polling error leaked token: %v", err)
	}
}

func TestTelegramLinkRequiresOwnContactAndSeparateConsent(t *testing.T) {
	f := newAdversarialBookingFixture(t)
	t.Setenv("TELEGRAM_BOT_TOKEN", "test-token")
	t.Setenv("TELEGRAM_BOT_USERNAME", "TappixBot")
	t.Setenv("TELEGRAM_WEBHOOK_SECRET", "test-webhook-secret")
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/bottest-token/") {
			t.Errorf("unexpected bot path: %s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":{}}`))
	}))
	defer bot.Close()
	oldBase := telegramAPIBase
	telegramAPIBase = bot.URL
	t.Cleanup(func() { telegramAPIBase = oldBase })

	var customerID string
	if err := f.db.QueryRow(t.Context(), `INSERT INTO customers(company_id,first_name,phone) VALUES($1,'Гость','+77001234567') RETURNING id`, f.company).Scan(&customerID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = f.db.Exec(context.Background(), `DELETE FROM customers WHERE id=$1`, customerID) })
	token, hash, err := newTelegramLinkToken()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(t.Context(), `INSERT INTO telegram_link_requests(token_hash,company_id,customer_id,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')`, hash, f.company, customerID); err != nil {
		t.Fatal(err)
	}
	post := func(payload string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/telegram/webhook", strings.NewReader(payload))
		req.Header.Set("X-Telegram-Bot-Api-Secret-Token", "test-webhook-secret")
		rec := httptest.NewRecorder()
		f.api.telegramWebhook(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("webhook returned %d: %s", rec.Code, rec.Body.String())
		}
	}
	post(fmt.Sprintf(`{"message":{"chat":{"id":1234,"type":"private"},"from":{"id":1234},"text":"/start %s"}}`, token))
	post(`{"message":{"chat":{"id":1234,"type":"private"},"from":{"id":1234},"contact":{"phone_number":"+77001234567","user_id":9999}}}`)
	var count int
	if err := f.db.QueryRow(t.Context(), `SELECT count(*) FROM telegram_customer_links WHERE company_id=$1`, f.company).Scan(&count); err != nil || count != 0 {
		t.Fatalf("foreign contact linked a card: count=%d err=%v", count, err)
	}
	post(`{"message":{"chat":{"id":1234,"type":"private"},"from":{"id":1234},"contact":{"phone_number":"8 (700) 123-45-67","user_id":1234}}}`)
	var subscribed bool
	if err := f.db.QueryRow(t.Context(), `SELECT consent_at IS NOT NULL FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2 AND telegram_user_id=1234`, f.company, customerID).Scan(&subscribed); err != nil || subscribed {
		t.Fatalf("contact unexpectedly consented: subscribed=%v err=%v", subscribed, err)
	}
	var otherCompany, otherCustomer string
	if err := f.db.QueryRow(t.Context(), `INSERT INTO companies(name,slug,status) VALUES('Second business',$1,'active') RETURNING id`, "telegram-other-"+customerID).Scan(&otherCompany); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = f.db.Exec(context.Background(), `DELETE FROM companies WHERE id=$1`, otherCompany) })
	if err := f.db.QueryRow(t.Context(), `INSERT INTO customers(company_id,first_name,phone) VALUES($1,'Гость','+77001234567') RETURNING id`, otherCompany).Scan(&otherCustomer); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = f.db.Exec(context.Background(), `DELETE FROM customers WHERE id=$1`, otherCustomer) })
	if _, err := f.db.Exec(t.Context(), `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id) VALUES($1,$2,1234,1234)`, otherCompany, otherCustomer); err != nil {
		t.Fatal(err)
	}
	var nonce string
	if err := f.db.QueryRow(t.Context(), `SELECT consent_nonce FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2`, f.company, customerID).Scan(&nonce); err != nil {
		t.Fatal(err)
	}
	agree := fmt.Sprintf(`{"callback_query":{"id":"agree","from":{"id":1234},"data":"subscribe:%s:%s"}}`, f.company, nonce)
	post(agree)
	if err := f.db.QueryRow(t.Context(), `SELECT consent_at IS NOT NULL FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2`, f.company, customerID).Scan(&subscribed); err != nil || !subscribed {
		t.Fatalf("explicit consent was not saved: subscribed=%v err=%v", subscribed, err)
	}
	if err := f.db.QueryRow(t.Context(), `SELECT consent_at IS NOT NULL FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2`, otherCompany, otherCustomer).Scan(&subscribed); err != nil || subscribed {
		t.Fatalf("consent leaked to another business: subscribed=%v err=%v", subscribed, err)
	}
	post(`{"message":{"chat":{"id":1234,"type":"private"},"from":{"id":1234},"text":"/stop"}}`)
	if err := f.db.QueryRow(t.Context(), `SELECT consent_at IS NOT NULL FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2`, f.company, customerID).Scan(&subscribed); err != nil || subscribed {
		t.Fatalf("/stop did not revoke consent: subscribed=%v err=%v", subscribed, err)
	}
	post(agree)
	if err := f.db.QueryRow(t.Context(), `SELECT consent_at IS NOT NULL FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2`, f.company, customerID).Scan(&subscribed); err != nil || subscribed {
		t.Fatalf("old callback restored consent: subscribed=%v err=%v", subscribed, err)
	}
}
