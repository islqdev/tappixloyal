package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func qaMulticardAssertCards(t *testing.T, f *tenantGuestFixture, access string, verified bool, indexes ...int) {
	t.Helper()
	w := f.call("GET", "/api/v1/customer/cards", access, "", "")
	tenantGuestStatus(t, w, 200)
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("wallet response can be cached")
	}
	var result struct {
		Data struct {
			Cards    []struct{ ID string }
			Verified bool
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Data.Verified != verified || len(result.Data.Cards) != len(indexes) {
		t.Fatalf("wallet verified=%v cards=%d; want verified=%v cards=%d", result.Data.Verified, len(result.Data.Cards), verified, len(indexes))
	}
	got := make(map[string]bool)
	for _, card := range result.Data.Cards {
		got[card.ID] = true
	}
	for _, i := range indexes {
		if !got[f.customers[i]] {
			t.Fatalf("missing fixture card %d", i)
		}
	}
}

func TestQAMulticard20261024UnverifiedSamePhone(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `UPDATE customers SET phone='+77001119999',email='same@example.test'`)
	ordinary := f.token(t, f.customers[0], f.companies[0], "customer", nil)
	qaMulticardAssertCards(t, f, ordinary, false, 0)
	for i := 1; i < len(f.customers); i++ {
		tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", ordinary, f.customers[i], ""), 403)
	}
	for i := 0; i < 2; i++ {
		f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,'same@example.test')`, f.companies[i], f.customers[i])
	}
	// Confirmation cannot upgrade an existing PIN/registration session.
	qaMulticardAssertCards(t, f, ordinary, false, 0)
	tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me?email=same@example.test&provider=email", ordinary, f.customers[1], ""), 403)
	verified := f.token(t, f.customers[0], f.companies[0], "customer", &guestWalletProof{"email", "same@example.test"})
	qaMulticardAssertCards(t, f, verified, true, 0, 1)
	tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", verified, f.customers[2], ""), 403)
}

func TestQAMulticard20261024NewCardNeedsNewProof(t *testing.T) {
	f := newTenantGuestFixture(t)
	for i := 0; i < 2; i++ {
		f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,'same@example.test')`, f.companies[i], f.customers[i])
	}
	proof := &guestWalletProof{"email", "same@example.test"}
	request := withGuestWalletProof(httptest.NewRequest("POST", "/", nil), proof.Provider, proof.Value)
	access, refresh, err := f.a.issueTokens(request, f.customers[0], f.companies[0], "customer")
	if err != nil {
		t.Fatal(err)
	}
	f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,'same@example.test')`, f.companies[2], f.customers[2])
	qaMulticardAssertCards(t, f, access, true, 0, 1)
	tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", access, f.customers[2], ""), 403)
	w := authCall(f.a.refresh, refreshInput{RefreshToken: refresh})
	tenantGuestStatus(t, w, 200)
	access = qaMulticardAccessCookie(t, w)
	qaMulticardAssertCards(t, f, access, true, 0, 1)
	tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", access, f.customers[2], ""), 403)
	fresh := f.token(t, f.customers[0], f.companies[0], "customer", proof)
	qaMulticardAssertCards(t, f, fresh, true, 0, 1, 2)
}

func TestQAMulticard20261024SelectedProfileMutationIsScoped(t *testing.T) {
	f := newTenantGuestFixture(t)
	for i := 0; i < 2; i++ {
		f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,'same@example.test')`, f.companies[i], f.customers[i])
	}
	access := f.token(t, f.customers[0], f.companies[0], "customer", &guestWalletProof{"email", "same@example.test"})
	body := fmt.Sprintf(`{"firstName":"Updated secondary","lastName":"QA","customerId":%q,"companyId":%q}`, f.customers[2], f.companies[2])
	tenantGuestStatus(t, f.call("PATCH", "/api/v1/customer/me", access, f.customers[1], body), 400)
	for i := range f.customers {
		var name string
		f.row(t, `SELECT first_name FROM customers WHERE id=$1`, &name, f.customers[i])
		if name != fmt.Sprintf("Guest %d", i) {
			t.Fatal("rejected extra identity fields changed a profile")
		}
	}
	body = `{"firstName":"Updated secondary","lastName":"QA"}`
	tenantGuestStatus(t, f.call("PATCH", "/api/v1/customer/me", access, f.customers[1], body), 200)
	for i, want := range []string{"Guest 0", "Updated secondary", "Guest 2"} {
		var got string
		f.row(t, `SELECT first_name FROM customers WHERE id=$1`, &got, f.customers[i])
		if got != want {
			t.Fatalf("fixture card %d changed to %q, want %q", i, got, want)
		}
	}
	tenantGuestStatus(t, f.call("PATCH", "/api/v1/customer/me", access, f.customers[2], body), 403)
	// A previous selection never mutates the anchor stored in the session.
	w := f.call("GET", "/api/v1/customer/me", access, "", "")
	tenantGuestStatus(t, w, 200)
	var profile struct{ Data struct{ ID string } }
	if err := json.Unmarshal(w.Body.Bytes(), &profile); err != nil || profile.Data.ID != f.customers[0] {
		t.Fatal("selection leaked into the next request without a card header")
	}
}

func qaMulticardAccessCookie(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == "tappix_guest_access" && cookie.Value != "" {
			return cookie.Value
		}
	}
	t.Fatal("guest access cookie missing")
	return ""
}

// Pending login credentials must be tied to the binding that issued them, not
// a later binding of the same address/account. This is separate from sessions.
func TestQAMulticard20261024PendingProofRejectsRelink(t *testing.T) {
	for _, channel := range []string{"email", "telegram-link", "telegram-otp"} {
		t.Run(channel, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			var slug, phone string
			f.row(t, `SELECT slug FROM companies WHERE id=$1`, &slug, f.companies[0])
			f.row(t, `SELECT phone FROM customers WHERE id=$1`, &phone, f.customers[0])
			link := func(i int, generation string) {
				t.Helper()
				if channel == "email" {
					f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email,verified_at) VALUES($1,$2,'same@example.test',$3::timestamptz)`, f.companies[i], f.customers[i], generation)
				} else {
					f.exec(t, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id,linked_at) VALUES($1,$2,123,123,$3::timestamptz)`, f.companies[i], f.customers[i], generation)
				}
			}
			for i := 0; i < 2; i++ {
				link(i, "2026-01-01T00:00:00Z")
			}
			code := ""
			telegramCodes := make(chan string, 1)
			if channel == "email" {
				oldSend := customerEmailSend
				t.Cleanup(func() { customerEmailSend = oldSend })
				customerEmailSend = func(_ context.Context, _, _, body string) error {
					code = regexp.MustCompile(`[0-9]{6}`).FindString(body)
					return nil
				}
			}
			if channel == "telegram-otp" {
				t.Setenv("TELEGRAM_BOT_TOKEN", "synthetic-multicard-test-token")
				t.Setenv("TELEGRAM_BOT_USERNAME", "MulticardFixtureBot")
				t.Setenv("TELEGRAM_DELIVERY_MODE", "polling")
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					var message struct{ Text string }
					if err := json.NewDecoder(r.Body).Decode(&message); err != nil {
						t.Error(err)
						w.WriteHeader(400)
						return
					}
					match := regexp.MustCompile(`: ([0-9]{6})\.`).FindStringSubmatch(message.Text)
					if len(match) != 2 {
						t.Error("Telegram fixture message does not contain a login code")
						w.WriteHeader(400)
						return
					}
					telegramCodes <- match[1]
					w.Header().Set("Content-Type", "application/json")
					fmt.Fprint(w, `{"ok":true,"result":{"message_id":1}}`)
				}))
				t.Cleanup(server.Close)
				oldBase := telegramAPIBase
				telegramAPIBase = server.URL
				t.Cleanup(func() { telegramAPIBase = oldBase })
			}
			var issuedKey string
			issue := func() (string, string) {
				t.Helper()
				code = ""
				switch channel {
				case "email":
					key := customerEmailKey("login", slug, "same@example.test")
					issuedKey = key
					if err := f.a.redis.Del(t.Context(), key+":cooldown").Err(); err != nil {
						t.Fatal(err)
					}
					tenantGuestStatus(t, f.call("POST", "/api/v1/customer/email/login/request", "", "", fmt.Sprintf(`{"company":%q,"email":"same@example.test"}`, slug)), 200)
					if code == "" {
						t.Fatal("local email stub did not receive a code")
					}
					return "/api/v1/customer/email/login/verify", fmt.Sprintf(`{"company":%q,"email":"same@example.test","code":%q}`, slug, code)
				case "telegram-otp":
					issuedKey = otpKey(slug, phone)
					tenantGuestStatus(t, f.call("POST", "/api/v1/customer/otp/request", "", "", fmt.Sprintf(`{"company":%q,"phone":%q}`, slug, phone)), 200)
					select {
					case code = <-telegramCodes:
					case <-time.After(time.Second):
						t.Fatal("local Telegram stub did not receive a code")
					}
					return "/api/v1/customer/otp/verify", fmt.Sprintf(`{"company":%q,"phone":%q,"code":%q}`, slug, phone, code)
				default:
					raw, err := f.a.telegramWalletURL(t.Context(), f.companies[0], f.customers[0], 123)
					if err != nil {
						t.Fatal(err)
					}
					parsed, err := url.Parse(raw)
					if err != nil {
						t.Fatal("invalid fixture wallet URL")
					}
					issuedKey = "telegram-wallet:" + otpHash(parsed.Fragment)
					return "/api/v1/customer/telegram/exchange", fmt.Sprintf(`{"token":%q}`, parsed.Fragment)
				}
			}
			path, body := issue()
			if channel != "telegram-link" {
				var wrong map[string]string
				if err := json.Unmarshal([]byte(body), &wrong); err != nil {
					t.Fatal(err)
				}
				wrong["code"] = "not-the-code"
				raw, _ := json.Marshal(wrong)
				tenantGuestStatus(t, f.call("POST", path, "", "", string(raw)), 401)
			}
			baseline := f.call("POST", path, "", "", body)
			tenantGuestStatus(t, baseline, 200)
			qaMulticardAssertCards(t, f, qaMulticardAccessCookie(t, baseline), true, 0, 1)
			tenantGuestStatus(t, f.call("POST", path, "", "", body), 401)
			path, body = issue()
			table := "telegram_customer_links"
			if channel == "email" {
				table = "customer_verified_emails"
			}
			f.exec(t, "DELETE FROM "+table+" WHERE customer_id=$1", f.customers[0])
			link(0, "2026-01-02T00:00:00Z")
			stale := f.call("POST", path, "", "", body)
			if stale.Code != http.StatusUnauthorized || len(stale.Result().Cookies()) != 0 {
				t.Errorf("pending %s survived unlink/relink: HTTP %d, cookies=%d", channel, stale.Code, len(stale.Result().Cookies()))
				if stale.Code == http.StatusOK {
					access := qaMulticardAccessCookie(t, stale)
					qaMulticardAssertCards(t, f, access, true, 0, 1)
					t.Log("stale credential established a new session that can list both synthetic cards")
				}
			}
			if strings.Contains(stale.Body.String(), "accessToken") {
				t.Error("access token exposed in response body")
			}
			tenantGuestStatus(t, f.call("POST", path, "", "", body), 401)
			path, body = issue()
			fresh := f.call("POST", path, "", "", body)
			tenantGuestStatus(t, fresh, 200)
			qaMulticardAssertCards(t, f, qaMulticardAccessCookie(t, fresh), true, 0, 1)

			for _, legacy := range []string{"without-version", "empty-version", "without-telegram-identity"} {
				if legacy == "without-telegram-identity" && channel != "telegram-otp" {
					continue
				}
				t.Run(legacy, func(t *testing.T) {
					path, body := issue()
					raw, err := f.a.redis.Get(t.Context(), issuedKey).Bytes()
					if err != nil {
						t.Fatal(err)
					}
					var record map[string]any
					if err = json.Unmarshal(raw, &record); err != nil {
						t.Fatal(err)
					}
					delete(record, "loginVersion")
					if legacy == "empty-version" {
						record["loginVersion"] = map[string]any{"bindingVersion": "", "companyEpoch": 0}
					}
					if legacy == "without-telegram-identity" {
						delete(record, "telegramUserId")
					}
					raw, _ = json.Marshal(record)
					if err = f.a.redis.Set(t.Context(), issuedKey, raw, time.Minute).Err(); err != nil {
						t.Fatal(err)
					}
					w := f.call("POST", path, "", "", body)
					tenantGuestStatus(t, w, 401)
					if len(w.Result().Cookies()) != 0 {
						t.Fatal("legacy pending credential issued cookies")
					}
				})
			}
			t.Run("company-block-and-unblock", func(t *testing.T) {
				path, body := issue()
				f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, f.companies[0])
				f.exec(t, `UPDATE companies SET status='active' WHERE id=$1`, f.companies[0])
				w := f.call("POST", path, "", "", body)
				tenantGuestStatus(t, w, 401)
				if len(w.Result().Cookies()) != 0 {
					t.Fatal("pending credential survived company block")
				}
				path, body = issue()
				tenantGuestStatus(t, f.call("POST", path, "", "", body), 200)
			})
		})
	}
}

type qaMulticardQueryTracer struct {
	prefix string
	after  func()
	once   sync.Once
}

type qaMulticardQueryKey struct{}

func (tracer *qaMulticardQueryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, qaMulticardQueryKey{}, data.SQL)
}

func (tracer *qaMulticardQueryTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	query, _ := ctx.Value(qaMulticardQueryKey{}).(string)
	if strings.HasPrefix(query, tracer.prefix) {
		tracer.once.Do(tracer.after)
	}
}

func TestQAMulticard20261024PendingVersionPinnedThroughPublication(t *testing.T) {
	for _, provider := range []string{"email", "telegram"} {
		for _, stage := range []string{"identity-read", "binding-snapshot"} {
			t.Run(provider+"/"+stage, func(t *testing.T) {
				f := newTenantGuestFixture(t)
				proof := &guestWalletProof{Provider: provider, Value: "same@example.test"}
				column, table := "verified_at", "customer_verified_emails"
				linkedAt := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
				if provider == "email" {
					f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email,verified_at) VALUES($1,$2,$3,$4)`, f.companies[0], f.customers[0], proof.Value, linkedAt)
				} else {
					proof.Value = "123"
					column, table = "linked_at", "telegram_customer_links"
					f.exec(t, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id,linked_at) VALUES($1,$2,123,123,$3)`, f.companies[0], f.customers[0], linkedAt)
				}
				var epoch int64
				if err := f.a.db.QueryRow(t.Context(), `SELECT auth_epoch FROM companies WHERE id=$1`, f.companies[0]).Scan(&epoch); err != nil {
					t.Fatal(err)
				}
				version := &guestLoginVersion{BindingVersion: guestBindingVersion(proof, linkedAt), CompanyEpoch: epoch}
				original := f.a.db
				changed := false
				prefix := "SELECT " + column + " FROM " + table
				if stage == "binding-snapshot" {
					prefix = "SELECT cu.id,link." + column
				}
				cfg := original.Config()
				cfg.ConnConfig.Tracer = &qaMulticardQueryTracer{prefix: prefix, after: func() {
					// Use a separate pool, not the connection whose result is being read.
					if _, err := original.Exec(t.Context(), "UPDATE "+table+" SET "+column+"=$2 WHERE customer_id=$1", f.customers[0], linkedAt.Add(time.Hour)); err != nil {
						t.Fatal(err)
					}
					changed = true
				}}
				traced, err := pgxpool.NewWithConfig(t.Context(), cfg)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(traced.Close)
				a := &api{db: traced, redis: f.a.redis, jwtSecret: f.a.jwtSecret}
				access, refresh, err := a.issueGuestLoginTokens(httptest.NewRequest("POST", "/", nil), f.customers[0], f.companies[0], proof, version)
				if !changed {
					t.Fatal("race fixture did not replace the binding")
				}
				if err != nil {
					if !invalidAuthIdentity(err) || access != "" || refresh != "" {
						t.Fatal("unexpected publication failure")
					}
					return
				}
				// A change after the final SQL snapshot can still race Redis, but
				// a published old generation must never be usable or refreshable.
				claims, err := a.verifyJWT(access)
				if err != nil {
					t.Fatal(err)
				}
				if !invalidAuthIdentity(a.validateAccessSession(t.Context(), &claims)) {
					t.Fatal("concurrent relink was adopted by the new session")
				}
				tenantGuestStatus(t, authCall(a.refresh, refreshInput{RefreshToken: refresh}), 401)
			})
		}
	}
}
