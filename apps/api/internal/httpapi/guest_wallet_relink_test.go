package httpapi

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGuestWalletSecondaryRelink(t *testing.T) {
	for _, provider := range []string{"email", "telegram"} {
		t.Run(provider, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			value := "same@example.test"
			table := "customer_verified_emails"
			if provider == "telegram" {
				value, table = "123", "telegram_customer_links"
			}
			link := func(i int, generation string) {
				if provider == "email" {
					f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email,verified_at) VALUES($1,$2,$3,$4::timestamptz)`, f.companies[i], f.customers[i], value, generation)
				} else {
					f.exec(t, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id,linked_at) VALUES($1,$2,123,123,$3::timestamptz)`, f.companies[i], f.customers[i], generation)
				}
			}
			for i := 0; i < 2; i++ {
				link(i, "2026-01-01T00:00:00Z")
			}
			login := func() (string, string) {
				t.Helper()
				r := withGuestWalletProof(httptest.NewRequest("POST", "/", nil), provider, value)
				access, refresh, err := f.a.issueTokens(r, f.customers[0], f.companies[0], "customer")
				if err != nil {
					t.Fatal(err)
				}
				return access, refresh
			}
			checkCards := func(access string, wantTarget bool) {
				t.Helper()
				w := f.call("GET", "/api/v1/customer/cards", access, "", "")
				tenantGuestStatus(t, w, 200)
				var result struct {
					Data struct {
						Cards []struct{ ID string }
					}
				}
				if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				found := make(map[string]bool)
				for _, card := range result.Data.Cards {
					found[card.ID] = true
				}
				if !found[f.customers[0]] || found[f.customers[1]] != wantTarget {
					t.Errorf("wallet list: anchor=%v secondary=%v, want secondary=%v", found[f.customers[0]], found[f.customers[1]], wantTarget)
				}
				status := 403
				if wantTarget {
					status = 200
				}
				for _, target := range []string{f.customers[1], strings.ToUpper(f.customers[1])} {
					w = f.call("GET", "/api/v1/customer/me", access, target, "")
					if w.Code != status {
						t.Errorf("secondary selection: got %d, want %d", w.Code, status)
					}
				}
			}
			rotate := func(refresh string) (string, string) {
				t.Helper()
				w := authCall(f.a.refresh, refreshInput{RefreshToken: refresh})
				tenantGuestStatus(t, w, 200)
				var access, next string
				for _, cookie := range w.Result().Cookies() {
					switch cookie.Name {
					case "tappix_guest_access":
						access = cookie.Value
					case "tappix_guest_refresh":
						next = cookie.Value
					}
				}
				if access == "" || next == "" {
					t.Fatal("refresh did not issue guest cookies")
				}
				return access, next
			}

			access, refresh := login()
			checkCards(access, true)
			// No request observes the unlink, so revocation cannot depend on a
			// failed request removing the card from the session.
			f.exec(t, "DELETE FROM "+table+" WHERE customer_id=$1", f.customers[1])
			link(1, "2026-01-02T00:00:00Z")
			checkCards(access, false)
			access, refresh = rotate(refresh)
			checkCards(access, false)
			fresh, freshRefresh := login()
			checkCards(fresh, true)
			// Refresh while unlinked must preserve the original generation too.
			f.exec(t, "DELETE FROM "+table+" WHERE customer_id=$1", f.customers[1])
			checkCards(fresh, false)
			fresh, _ = rotate(freshRefresh)
			link(1, "2026-01-03T00:00:00Z")
			checkCards(fresh, false)
			access, _ = rotate(refresh)
			checkCards(access, false)
		})
	}
}

func TestGuestWalletLegacyBindingSnapshot(t *testing.T) {
	for _, provider := range []string{"email", "telegram"} {
		t.Run(provider, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			value := "same@example.test"
			if provider == "email" {
				f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,$3)`, f.companies[0], f.customers[0], value)
			} else {
				value = "123"
				f.exec(t, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id) VALUES($1,$2,123,123)`, f.companies[0], f.customers[0])
			}
			r := withGuestWalletProof(httptest.NewRequest("POST", "/", nil), provider, value)
			access, refresh, err := f.a.issueTokens(r, f.customers[0], f.companies[0], "customer")
			if err != nil {
				t.Fatal(err)
			}
			raw, err := f.a.redis.Get(t.Context(), "refresh:"+tokenHash(refresh)).Bytes()
			if err != nil {
				t.Fatal(err)
			}
			// Simulate the old persisted format without per-card generations.
			var session sessionData
			if err = json.Unmarshal(raw, &session); err != nil {
				t.Fatal(err)
			}
			raw, err = json.Marshal(session)
			if err != nil {
				t.Fatal(err)
			}
			for _, key := range []string{"authsession:" + session.SessionID, "refresh:" + tokenHash(refresh)} {
				if err = f.a.redis.Set(t.Context(), key, raw, 0).Err(); err != nil {
					t.Fatal(err)
				}
			}
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/cards", access, "", ""), 401)
			tenantGuestStatus(t, authCall(f.a.refresh, refreshInput{RefreshToken: refresh}), 401)
			ordinary := f.token(t, f.customers[0], f.companies[0], "customer", nil)
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", ordinary, "", ""), 200)
		})
	}
}
