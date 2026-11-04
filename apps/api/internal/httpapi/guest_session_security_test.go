package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPINSessionIsRevokedWhenPINHashChanges(t *testing.T) {
	f := newTenantGuestFixture(t)
	const firstHash = "fixture-pin-hash-v1"
	f.exec(t, `UPDATE customers SET pin_hash=$3 WHERE company_id=$1 AND id=$2`, f.companies[0], f.customers[0], firstHash)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/customer/login", nil)
	req = req.WithContext(context.WithValue(req.Context(), authKey("credentialVersion"), tokenHash("customer-pin:"+firstHash)))
	access, refresh, err := f.a.issueTokens(req, f.customers[0], f.companies[0], "customer")
	if err != nil {
		t.Fatal(err)
	}
	if code := authAccess(f.a, access, "/api/v1/customer/me"); code != http.StatusNoContent {
		t.Fatalf("fresh PIN session rejected: %d", code)
	}

	f.exec(t, `UPDATE customers SET pin_hash='fixture-pin-hash-v2' WHERE company_id=$1 AND id=$2`, f.companies[0], f.customers[0])
	if code := authAccess(f.a, access, "/api/v1/customer/me"); code != http.StatusUnauthorized {
		t.Fatalf("old access survived PIN change: %d", code)
	}
	if code := authCall(f.a.refresh, refreshInput{RefreshToken: refresh}).Code; code != http.StatusUnauthorized {
		t.Fatalf("old refresh survived PIN change: %d", code)
	}
}

func TestGuestSessionChannelRevocation(t *testing.T) {
	for _, provider := range []string{"email", "telegram"} {
		t.Run(provider, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			value := "verified@example.test"
			if provider == "telegram" {
				value = "1234567"
			}
			link := func() {
				if provider == "email" {
					f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,$3)`, f.companies[0], f.customers[0], value)
				} else {
					f.exec(t, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id) VALUES($1,$2,1234567,1234567)`, f.companies[0], f.customers[0])
				}
			}
			link()
			r := withGuestWalletProof(httptest.NewRequest("POST", "/", nil), provider, value)
			access, refresh, err := f.a.issueTokens(r, f.customers[0], f.companies[0], "customer")
			if err != nil {
				t.Fatal(err)
			}
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", access, "", ""), 200)
			if provider == "email" {
				f.exec(t, `DELETE FROM customer_verified_emails WHERE customer_id=$1`, f.customers[0])
			} else {
				f.exec(t, `DELETE FROM telegram_customer_links WHERE customer_id=$1`, f.customers[0])
			}
			checkRevoked := func() {
				for _, card := range []string{"", f.customers[0]} {
					if w := f.call("GET", "/api/v1/customer/me", access, card, ""); w.Code != 401 {
						t.Errorf("revoked channel session reads card: %d", w.Code)
					}
				}
				if w := authCall(f.a.refresh, refreshInput{RefreshToken: refresh}); w.Code != 401 {
					t.Errorf("revoked channel session refresh: %d", w.Code)
				}
			}
			checkRevoked()
			link()
			checkRevoked()
			fresh := f.token(t, f.customers[0], f.companies[0], "customer", &guestWalletProof{Provider: provider, Value: value})
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", fresh, "", ""), 200)
		})
	}
}

func TestGuestSessionEmailReplacementAndLegacyProof(t *testing.T) {
	for _, change := range []string{"replace-email", "legacy-proof"} {
		t.Run(change, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			f.exec(t, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,'old@example.test')`, f.companies[0], f.customers[0])
			r := withGuestWalletProof(httptest.NewRequest("POST", "/", nil), "email", "old@example.test")
			access, refresh, err := f.a.issueTokens(r, f.customers[0], f.companies[0], "customer")
			if err != nil {
				t.Fatal(err)
			}
			if change == "replace-email" {
				f.exec(t, `UPDATE customer_verified_emails SET email='new@example.test',verified_at=now() WHERE customer_id=$1`, f.customers[0])
			} else {
				raw, err := f.a.redis.Get(t.Context(), "refresh:"+tokenHash(refresh)).Bytes()
				if err != nil {
					t.Fatal(err)
				}
				var session sessionData
				if err = json.Unmarshal(raw, &session); err != nil {
					t.Fatal(err)
				}
				session.CredentialVersion = ""
				raw, err = json.Marshal(session)
				if err != nil {
					t.Fatal(err)
				}
				for _, key := range []string{"authsession:" + session.SessionID, "refresh:" + tokenHash(refresh)} {
					if err = f.a.redis.Set(t.Context(), key, raw, 0).Err(); err != nil {
						t.Fatal(err)
					}
				}
			}
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", access, "", ""), 401)
			tenantGuestStatus(t, authCall(f.a.refresh, refreshInput{RefreshToken: refresh}), 401)
			cardOnly := f.token(t, f.customers[0], f.companies[0], "customer", nil)
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", cardOnly, "", ""), 200)
			tenantGuestStatus(t, f.call("GET", "/api/v1/customer/me", cardOnly, f.customers[1], ""), 403)
		})
	}
}
