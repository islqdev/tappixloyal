package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

func TestCustomerEmailIntegration(t *testing.T) {
	dsn, addr := os.Getenv("EMAIL_TEST_DATABASE_URL"), os.Getenv("OTP_TEST_REDIS")
	if dsn == "" || addr == "" {
		t.Skip("requires isolated email database and Redis")
	}
	ctx := t.Context()
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// This fixture runs only in a disposable database, never in the application DB.
	_, err = db.Exec(ctx, `CREATE TABLE companies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),slug text,status text,deleted_at timestamptz,auth_epoch bigint NOT NULL DEFAULT 0); CREATE TABLE customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid REFERENCES companies(id),deleted_at timestamptz,email text);`)
	if err != nil {
		t.Fatal(err)
	}
	migration, err := os.ReadFile("../../migrations/000052_customer_verified_email.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(ctx, string(migration)); err != nil {
		t.Fatal(err)
	}
	cache := redis.NewClient(&redis.Options{Addr: addr})
	defer cache.Close()
	a := &api{db: db, redis: cache, jwtSecret: []byte("isolated-email-test-secret")}
	var company, customer string
	if err = db.QueryRow(ctx, `INSERT INTO companies(slug,status) VALUES('email-test','active') RETURNING id`).Scan(&company); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow(ctx, `INSERT INTO customers(company_id,email) VALUES($1,'old@example.com') RETURNING id`, company).Scan(&customer); err != nil {
		t.Fatal(err)
	}
	claims := tokenClaims{Subject: customer, CompanyID: company, Role: "customer", Audience: "guest"}
	call := func(handler http.HandlerFunc, body map[string]string, authenticated bool) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest("POST", "/", strings.NewReader(string(raw)))
		if authenticated {
			r = r.WithContext(context.WithValue(r.Context(), identityKey, claims))
		}
		w := httptest.NewRecorder()
		handler(w, r)
		return w
	}
	oldSend := customerEmailSend
	defer func() { customerEmailSend = oldSend }()
	code := ""
	sends := 0
	customerEmailSend = func(_ context.Context, _, _, body string) error {
		sends++
		code = regexp.MustCompile(`[0-9]{6}`).FindString(body)
		return nil
	}
	if w := call(a.customerEmailLoginRequest, map[string]string{"company": "email-test", "email": "old@example.com"}, false); w.Code != 200 || sends != 0 {
		t.Fatal("unverified legacy email used for login")
	}
	if w := call(a.customerEmailRequest, map[string]string{"email": "new@example.com"}, true); w.Code != 200 {
		t.Fatalf("request failed: %d", w.Code)
	}
	if w := call(a.customerEmailConfirm, map[string]string{"code": "wrong"}, true); w.Code != 401 {
		t.Fatal("wrong code accepted")
	}
	if w := call(a.customerEmailConfirm, map[string]string{"code": code}, true); w.Code != 200 {
		t.Fatalf("confirmation failed: %d", w.Code)
	}
	if w := call(a.customerEmailConfirm, map[string]string{"code": code}, true); w.Code != 401 {
		t.Fatal("confirmation replay accepted")
	}
	if w := call(a.customerEmailLoginRequest, map[string]string{"company": "email-test", "email": "new@example.com"}, false); w.Code != 200 {
		t.Fatal("login request failed")
	}
	input := map[string]string{"company": "other-business", "email": "new@example.com", "code": code}
	if w := call(a.customerEmailLoginVerify, input, false); w.Code != 401 {
		t.Fatal("cross-tenant login accepted")
	}
	input["company"] = "email-test"
	w := call(a.customerEmailLoginVerify, input, false)
	if w.Code != 200 || len(w.Result().Cookies()) == 0 {
		t.Fatalf("login did not issue session: %d", w.Code)
	}
	var access, refresh string
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == "tappix_guest_access" {
			access = cookie.Value
		}
		if cookie.Name == "tappix_guest_refresh" {
			refresh = cookie.Value
		}
	}
	if authAccess(a, access, "/api/v1/customer/me") != 204 {
		t.Fatal("email-issued guest session rejected")
	}
	refreshed := authCall(a.refresh, refreshInput{refresh})
	if refreshed.Code != 200 || strings.Contains(refreshed.Body.String(), "accessToken") {
		t.Fatal("guest refresh failed or exposed tokens")
	}
	for _, cookie := range refreshed.Result().Cookies() {
		if cookie.Name == "tappix_guest_access" {
			access = cookie.Value
		}
	}
	if authAccess(a, access, "/api/v1/customer/me") != 204 {
		t.Fatal("refreshed email session rejected")
	}
	if authCall(a.logout, refreshInput{refresh}).Code != 200 || authAccess(a, access, "/api/v1/customer/me") != 401 {
		t.Fatal("email session was not revoked")
	}
	if w := call(a.customerEmailLoginVerify, input, false); w.Code != 401 {
		t.Fatal("login replay accepted")
	}
	cache.Del(ctx, customerEmailKey("login", "email-test", "new@example.com")+":cooldown")
	customerEmailSend = func(context.Context, string, string, string) error { return errors.New("test delivery failure") }
	if w := call(a.customerEmailLoginRequest, map[string]string{"company": "email-test", "email": "new@example.com"}, false); w.Code != 200 {
		t.Fatal("delivery error leaks account existence")
	}
	if exists := cache.Exists(ctx, customerEmailKey("login", "email-test", "new@example.com")).Val(); exists != 0 {
		t.Fatal("failed delivery left valid code")
	}
}
