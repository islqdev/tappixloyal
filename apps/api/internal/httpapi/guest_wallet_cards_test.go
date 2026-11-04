package httpapi

import (
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestGuestWalletRejectsUnverifiedSelection(t *testing.T) {
	a := &api{}
	for _, id := range []string{"invalid", "22222222-2222-2222-2222-222222222222"} {
		r := httptest.NewRequest("GET", "/api/v1/customer/me", nil)
		r.Header.Set("X-Tappix-Card", id)
		w := httptest.NewRecorder()
		claims := tokenClaims{Subject: "first", Role: "customer"}
		if a.selectGuestCard(w, r, &claims) || w.Code != 403 {
			t.Fatal("unverified selection allowed")
		}
	}
}

func TestGuestWalletIntegration(t *testing.T) {
	dsn, addr := os.Getenv("WALLET_TEST_DATABASE_URL"), os.Getenv("OTP_TEST_REDIS")
	if dsn == "" || addr == "" {
		t.Skip("requires isolated wallet database and Redis")
	}
	ctx := t.Context()
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Explicit disposable database only; do not point this fixture at application data.
	_, err = db.Exec(ctx, `CREATE TABLE companies(id uuid PRIMARY KEY, name text,slug text,status text,deleted_at timestamptz,auth_epoch bigint NOT NULL DEFAULT 0);
 CREATE TABLE customers(id uuid PRIMARY KEY,company_id uuid,deleted_at timestamptz,total_points int,total_visits int,pin_hash text);
 CREATE TABLE customer_verified_emails(company_id uuid,customer_id uuid,email text,verified_at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE telegram_customer_links(company_id uuid,customer_id uuid,telegram_user_id bigint,linked_at timestamptz NOT NULL DEFAULT now());`)
	if err != nil {
		t.Fatal(err)
	}
	cache := redis.NewClient(&redis.Options{Addr: addr})
	defer cache.Close()
	a := &api{db: db, redis: cache, jwtSecret: []byte("isolated-wallet-integration-secret")}
	companies := []string{"11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222", "33333333-3333-3333-3333-333333333333"}
	ids := []string{"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "cccccccc-cccc-cccc-cccc-cccccccccccc"}
	for i, id := range ids {
		if _, err = db.Exec(ctx, `INSERT INTO companies(id,name,slug,status,deleted_at) VALUES($1,$2,$2,'active',NULL)`, companies[i], "business-"+id[:1]); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(ctx, `INSERT INTO customers(id,company_id,deleted_at,total_points,total_visits,pin_hash) VALUES($1,$2,NULL,$3,$4,'fixture-pin-hash')`, id, companies[i], 100*(i+1), i+1); err != nil {
			t.Fatal(err)
		}
		email := "same@example.test"
		tg := int64(123)
		if i == 2 {
			email = "other@example.test"
			tg = 456
		}
		if _, err = db.Exec(ctx, `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,$3)`, companies[i], id, email); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(ctx, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id) VALUES($1,$2,$3)`, companies[i], id, tg); err != nil {
			t.Fatal(err)
		}
	}
	for _, proof := range []*guestWalletProof{{"email", "same@example.test"}, {"telegram", "123"}} {
		req := withGuestWalletProof(httptest.NewRequest("POST", "/", nil), proof.Provider, proof.Value)
		token, refresh, err := a.issueTokens(req, ids[0], companies[0], "customer")
		if err != nil {
			t.Fatal(err)
		}
		// Refresh preserves the channel proof, and the JWT never contains the identity.
		claims, err := a.verifyJWT(token)
		if err != nil {
			t.Fatal(err)
		}
		if claims.WalletProof != nil {
			t.Fatal("identity leaked in JWT")
		}
		raw, err := cache.Get(ctx, "refresh:"+tokenHash(refresh)).Bytes()
		if err != nil {
			t.Fatal(err)
		}
		var session sessionData
		if json.Unmarshal(raw, &session) != nil || session.WalletProof.Value != proof.Value {
			t.Fatal("proof not persisted")
		}
		token, _, err = a.publishSession(req, session, tokenHash(refresh), string(raw))
		if err != nil {
			t.Fatal(err)
		}
		claims, err = a.verifyJWT(token)
		if err != nil {
			t.Fatal(err)
		}
		if err = a.validateAccessSession(ctx, &claims); err != nil {
			t.Fatal(err)
		}
		call := func(target string, handler http.HandlerFunc) *httptest.ResponseRecorder {
			r := httptest.NewRequest("GET", "/api/v1/customer/me", nil)
			r.Header.Set("Authorization", "Bearer "+token)
			r.Header.Set("X-Tappix-Card", target)
			w := httptest.NewRecorder()
			a.authenticate(handler).ServeHTTP(w, r)
			return w
		}
		w := call("", a.customerCards)
		var result struct {
			Data struct {
				Cards []struct {
					ID     string `json:"id"`
					Points int    `json:"points"`
				}
				Verified bool
			}
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Data.Cards) != 2 || !result.Data.Verified {
			t.Fatalf("list failed: %d %s", w.Code, w.Body.String())
		}
		selected := func(w http.ResponseWriter, r *http.Request) {
			c := identity(r)
			if c.Subject != ids[1] || c.CompanyID != companies[1] {
				t.Error("wrong card scope")
			}
			w.WriteHeader(204)
		}
		if w = call(ids[1], selected); w.Code != 204 {
			t.Fatalf("switch failed: %d", w.Code)
		}
		if w = call(ids[2], selected); w.Code != 403 {
			t.Fatal("unrelated identity accepted")
		}
		if _, err = db.Exec(ctx, `UPDATE companies SET status='blocked' WHERE id=$1`, companies[1]); err != nil {
			t.Fatal(err)
		}
		if w = call(ids[1], selected); w.Code != 403 {
			t.Fatal("blocked company accepted")
		}
		db.Exec(ctx, `UPDATE companies SET status='active' WHERE id=$1`, companies[1])
		table, column := "customer_verified_emails", "email"
		var value any = proof.Value
		if proof.Provider == "telegram" {
			table, column, value = "telegram_customer_links", "telegram_user_id", int64(123)
		}
		// Table/column are fixed test constants, never request data.
		if _, err = db.Exec(ctx, "DELETE FROM "+table+" WHERE customer_id=$1", ids[1]); err != nil {
			t.Fatal(err)
		}
		if w = call(ids[1], selected); w.Code != 403 {
			t.Fatal("unlinked target accepted")
		}
		if _, err = db.Exec(ctx, "INSERT INTO "+table+"(company_id,customer_id,"+column+") VALUES($1,$2,$3)", companies[1], ids[1], value); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(ctx, "DELETE FROM "+table+" WHERE customer_id=$1", ids[0]); err != nil {
			t.Fatal(err)
		}
		if w = call(ids[1], selected); w.Code != 401 {
			t.Fatalf("revoked anchor session was not invalidated: %d", w.Code)
		}
		if _, err = db.Exec(ctx, "INSERT INTO "+table+"(company_id,customer_id,"+column+") VALUES($1,$2,$3)", companies[0], ids[0], value); err != nil {
			t.Fatal(err)
		}
		if _, err = a.revokeSession(ctx, ids[0], claims.SessionID); err != nil {
			t.Fatal(err)
		}
		if w = call(ids[1], selected); w.Code != 401 {
			t.Fatal("logged out session accepted")
		}
	}
	// An ordinary card session cannot inherit existing channel links as proof.
	issueRequest := httptest.NewRequest("POST", "/", nil)
	issueRequest = issueRequest.WithContext(context.WithValue(issueRequest.Context(), authKey("credentialVersion"), customerPINCredentialVersion("fixture-pin-hash")))
	token, _, err := a.issueTokens(issueRequest, ids[0], companies[0], "customer")
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/api/v1/customer/cards", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	a.authenticate(http.HandlerFunc(a.customerCards)).ServeHTTP(w, r)
	var ordinary struct {
		Data struct {
			Cards    []json.RawMessage
			Verified bool
		}
	}
	if json.Unmarshal(w.Body.Bytes(), &ordinary) != nil || ordinary.Data.Verified || len(ordinary.Data.Cards) != 1 {
		t.Fatal("ordinary session expanded")
	}
}
