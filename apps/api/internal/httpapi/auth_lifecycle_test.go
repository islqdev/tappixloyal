package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

func authFixture(t *testing.T) (*api, string, string) {
	t.Helper()
	dsn, addr := os.Getenv("AUTH_TEST_DATABASE_URL"), os.Getenv("TEST_REDIS_ADDR")
	if dsn == "" {
		dsn = os.Getenv("TEST_DATABASE_URL")
	}
	if dsn == "" || addr == "" {
		t.Skip("requires isolated TEST_DATABASE_URL and TEST_REDIS_ADDR")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("auth_test_%d", time.Now().UnixNano())
	if _, err = admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE"); admin.Close() })
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	_, err = db.Exec(ctx, `CREATE TABLE companies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),status text DEFAULT 'active',deleted_at timestamptz,auth_epoch bigint NOT NULL DEFAULT 0);
CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,role text DEFAULT 'company_owner',status text DEFAULT 'active',deleted_at timestamptz,password_hash text DEFAULT 'test-hash',updated_at timestamptz,email text,first_name text DEFAULT '',last_name text DEFAULT '',mfa_enabled bool DEFAULT false,mfa_secret text,mfa_enabled_at timestamptz,auth_epoch bigint NOT NULL DEFAULT 0,last_login_at timestamptz);
CREATE TABLE company_memberships(company_id uuid,user_id uuid,role text DEFAULT 'owner',status text DEFAULT 'active');
CREATE TABLE customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,deleted_at timestamptz,pin_hash text DEFAULT 'fixture-pin-hash');
CREATE TABLE support_sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid,company_id uuid,expires_at timestamptz,revoked_at timestamptz,company_auth_epoch bigint NOT NULL DEFAULT 0);`)
	if err != nil {
		t.Fatal(err)
	}
	var company, user string
	if err = db.QueryRow(ctx, "INSERT INTO companies DEFAULT VALUES RETURNING id").Scan(&company); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRow(ctx, "INSERT INTO users(company_id) VALUES($1) RETURNING id", company).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(ctx, "INSERT INTO company_memberships(company_id,user_id) VALUES($1,$2)", company, user); err != nil {
		t.Fatal(err)
	}
	cache := redis.NewClient(&redis.Options{Addr: addr})
	a := &api{db: db, redis: cache, jwtSecret: []byte("isolated-auth-test-secret")}
	t.Cleanup(func() { a.revokeUserSessions(httptest.NewRequest("POST", "/", nil), user); cache.Close() })
	return a, user, company
}

func authCall(handler http.HandlerFunc, body any) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(body)
	w := httptest.NewRecorder()
	handler(w, httptest.NewRequest("POST", "/api/v1/auth/test", strings.NewReader(string(raw))))
	return w
}

func authAccess(a *api, token, path string, roles ...string) int {
	r := httptest.NewRequest("GET", path, nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	var next http.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })
	if len(roles) > 0 {
		next = a.requireRoles(next, roles...)
	}
	a.authenticate(next).ServeHTTP(w, r)
	return w.Code
}

func authCookie(w *httptest.ResponseRecorder, name string) string {
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == name {
			return cookie.Value
		}
	}
	return ""
}

func TestAuthLogoutRevokesAccessImmediately(t *testing.T) {
	a, user, company := authFixture(t)
	access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	if code := authAccess(a, access, "/api/v1/auth/me"); code != 204 {
		t.Fatalf("initial access: %d", code)
	}
	if w := authCall(a.logout, refreshInput{refresh}); w.Code != 200 {
		t.Fatalf("logout: %d", w.Code)
	}
	if code := authAccess(a, access, "/api/v1/auth/me"); code != 401 {
		t.Fatalf("revoked access: %d", code)
	}
}

func TestAuthUsesCurrentMembershipAndUser(t *testing.T) {
	for _, change := range []string{"UPDATE company_memberships SET role='staff'", "DELETE FROM company_memberships", "UPDATE company_memberships SET status='suspended'", "UPDATE users SET status='disabled'", "UPDATE users SET deleted_at=now()", "UPDATE companies SET status='blocked'"} {
		t.Run(change, func(t *testing.T) {
			a, user, company := authFixture(t)
			access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := a.db.Exec(t.Context(), change); err != nil {
				t.Fatal(err)
			}
			if code := authAccess(a, access, "/api/v1/owner-only", "company_owner"); code == 204 {
				t.Fatal("stale owner access accepted")
			}
			w := authCall(a.refresh, refreshInput{refresh})
			if strings.Contains(change, "staff") {
				claims, err := a.verifyJWT(authCookie(w, "tappix_access"))
				if w.Code != 200 || err != nil || claims.Role != "employee" {
					t.Fatal("refresh retained stale role")
				}
			} else if w.Code != 401 {
				t.Fatalf("inactive identity refresh: %d", w.Code)
			}
		})
	}
}

func TestAuthResetIsSingleUseAndRevokesAccess(t *testing.T) {
	a, user, company := authFixture(t)
	access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	token := "reset-" + user
	key := "password-reset:" + tokenHash(token)
	if err := a.redis.Set(t.Context(), key, resetCredentialJSONForTest(t, a, user), time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.redis.Del(context.Background(), key) })
	if w := authCall(a.resetPassword, resetPasswordInput{token, "short"}); w.Code != 422 {
		t.Fatalf("weak password: %d", w.Code)
	}
	if w := authCall(a.resetPassword, resetPasswordInput{token, strings.Repeat("x", 73)}); w.Code != 422 {
		t.Fatalf("oversized password: %d", w.Code)
	}
	const callers = 20
	start := make(chan struct{})
	codes := make(chan int, callers)
	var workers sync.WaitGroup
	for range callers {
		workers.Add(1)
		go func() {
			defer workers.Done()
			<-start
			codes <- authCall(a.resetPassword, resetPasswordInput{token, "changed-password"}).Code
		}()
	}
	close(start)
	workers.Wait()
	close(codes)
	successes := 0
	for code := range codes {
		if code == 200 {
			successes++
		} else if code != 410 {
			t.Errorf("reset status: %d", code)
		}
	}
	if successes != 1 {
		t.Errorf("reset succeeded %d times, want 1", successes)
	}
	if code := authAccess(a, access, "/api/v1/auth/me"); code != 401 {
		t.Errorf("access after reset: %d", code)
	}
	if w := authCall(a.refresh, refreshInput{refresh}); w.Code != 401 {
		t.Errorf("refresh after reset: %d", w.Code)
	}
}

func TestAuthRateLimitFailsClosed(t *testing.T) {
	cache := redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1, DialTimeout: 20 * time.Millisecond})
	defer cache.Close()
	a := &api{redis: cache}
	for _, path := range []string{"/api/v1/auth/login", "/api/v1/auth/reset-password", "/api/v1/auth/mfa/verify", "/api/v1/customer/telegram/exchange"} {
		w := httptest.NewRecorder()
		a.rateLimit(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })).ServeHTTP(w, httptest.NewRequest("POST", path, nil))
		if w.Code != 503 {
			t.Errorf("%s: %d, want 503", path, w.Code)
		}
	}
}

func TestAuthLogoutAfterRotationRevokesSuccessor(t *testing.T) {
	a, user, company := authFixture(t)
	access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	w := authCall(a.refresh, refreshInput{refresh})
	if w.Code != 200 {
		t.Fatal("refresh failed")
	}
	nextAccess := authCookie(w, "tappix_access")
	nextRefresh := authCookie(w, "tappix_refresh")
	if nextAccess == "" || nextRefresh == "" {
		t.Fatal("refresh did not rotate HttpOnly cookies")
	}
	if ttl := a.redis.TTL(t.Context(), "authlogout:"+tokenHash(refresh)).Val(); ttl <= 0 || ttl > 15*time.Minute {
		t.Fatal("logout race alias has unbounded retention")
	}
	if authCall(a.logout, refreshInput{refresh}).Code != 200 {
		t.Fatal("logout failed")
	}
	for _, token := range []string{access, nextAccess} {
		if code := authAccess(a, token, "/api/v1/auth/me"); code != 401 {
			t.Errorf("revoked access: %d", code)
		}
	}
	if authCall(a.refresh, refreshInput{nextRefresh}).Code != 401 {
		t.Fatal("successor survived logout")
	}
}

func TestAuthRevocationPreventsInFlightPublication(t *testing.T) {
	for _, operation := range []string{"logout", "reset"} {
		t.Run(operation, func(t *testing.T) {
			a, user, company := authFixture(t)
			r := httptest.NewRequest("POST", "/", nil)
			access, refresh, err := a.issueTokens(r, user, company, "company_owner")
			if err != nil {
				t.Fatal(err)
			}
			raw, err := a.redis.Get(t.Context(), "refresh:"+tokenHash(refresh)).Result()
			if err != nil {
				t.Fatal(err)
			}
			var session sessionData
			if json.Unmarshal([]byte(raw), &session) != nil {
				t.Fatal("bad fixture")
			}
			claims, _ := a.verifyJWT(access)
			if operation == "logout" {
				if authCall(a.logout, refreshInput{refresh}).Code != 200 {
					t.Fatal("logout failed")
				}
			} else {
				key := "password-reset:" + tokenHash(user)
				if err := a.redis.Set(t.Context(), key, resetCredentialJSONForTest(t, a, user), time.Minute).Err(); err != nil {
					t.Fatal(err)
				}
				if authCall(a.resetPassword, resetPasswordInput{user, "replacement-password"}).Code != 200 {
					t.Fatal("reset failed")
				}
			}
			if _, _, err := a.publishSession(r, session, tokenHash(refresh), raw); err == nil {
				t.Fatal("in-flight refresh restored session")
			}
			parentRequest := r.WithContext(context.WithValue(r.Context(), identityKey, claims))
			if _, _, err := a.issueTokens(parentRequest, user, company, "company_owner"); err == nil {
				t.Fatal("revoked parent issued new session")
			}
			parentRequest = parentRequest.WithContext(context.WithValue(parentRequest.Context(), authKey("parentSessionRaw"), raw))
			newSession := session
			newSession.SessionID = ""
			if _, _, err := a.publishSession(parentRequest, newSession, "", ""); err == nil {
				t.Fatal("in-flight workspace issuance restored session")
			}
			if operation == "reset" {
				loginRequest := r.WithContext(context.WithValue(r.Context(), authKey("credentialVersion"), session.CredentialVersion))
				if _, _, err := a.issueTokens(loginRequest, user, company, "company_owner"); err == nil {
					t.Fatal("old password verification issued a session")
				}
				// Issuance validated before reset may still publish, but its old
				// password fingerprint cannot authenticate or refresh afterward.
				staleAccess, staleRefresh, err := a.publishSession(r, newSession, "", "")
				if err != nil {
					t.Fatal(err)
				}
				if authAccess(a, staleAccess, "/api/v1/auth/me") != 401 || authCall(a.refresh, refreshInput{staleRefresh}).Code != 401 {
					t.Fatal("old credential version survived reset")
				}
			}
		})
	}
}

func TestAuthDeleteSessionIsTenantAndSubjectBound(t *testing.T) {
	a, user, company := authFixture(t)
	r := httptest.NewRequest("DELETE", "/", nil)
	access, refresh, err := a.issueTokens(r, user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	claims, _ := a.verifyJWT(access)
	r.SetPathValue("id", claims.SessionID)
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{Subject: "another-user"}))
	w := httptest.NewRecorder()
	a.deleteSession(w, r)
	if w.Code != 404 || authAccess(a, access, "/api/v1/auth/me") != 204 {
		t.Fatal("another subject revoked session")
	}
	// Losing an index must not turn an acknowledged logout into a no-op.
	if err := a.redis.Del(t.Context(), "sessions:"+user).Err(); err != nil {
		t.Fatal(err)
	}
	r = r.WithContext(context.WithValue(r.Context(), identityKey, claims))
	w = httptest.NewRecorder()
	a.deleteSession(w, r)
	if w.Code != 200 || authAccess(a, access, "/api/v1/auth/me") != 401 || authCall(a.refresh, refreshInput{refresh}).Code != 401 {
		t.Fatal("delete-session left usable credentials")
	}
}

func TestAuthSupportTracksPlatformSessionAndRole(t *testing.T) {
	for _, change := range []string{"logout", "parent-expiry", "UPDATE users SET role='employee'", "UPDATE users SET status='blocked'", "UPDATE support_sessions SET revoked_at=now()", "UPDATE support_sessions SET expires_at=now()-interval '1 second'"} {
		t.Run(change, func(t *testing.T) {
			a, user, company := authFixture(t)
			if _, err := a.db.Exec(t.Context(), "UPDATE users SET role='super_admin',company_id=NULL,mfa_enabled=true WHERE id=$1", user); err != nil {
				t.Fatal(err)
			}
			access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, "", "super_admin")
			if err != nil {
				t.Fatal(err)
			}
			parent, _ := a.verifyJWT(access)
			var id string
			if err := a.db.QueryRow(t.Context(), "INSERT INTO support_sessions(actor_id,company_id,expires_at) VALUES($1,$2,now()+interval '1 hour') RETURNING id", user, company).Scan(&id); err != nil {
				t.Fatal(err)
			}
			support, err := a.signJWT(tokenClaims{Subject: user, CompanyID: company, Role: "company_owner", Audience: "support", SupportSessionID: id, SessionID: parent.SessionID, ExpiresAt: time.Now().Add(time.Hour).Unix()})
			if err != nil {
				t.Fatal(err)
			}
			if authAccess(a, access, "/api/v1/admin/companies") != 204 || authAccess(a, support, "/api/v1/company") != 204 {
				t.Fatal("valid platform/support access rejected")
			}
			if authAccess(a, support, "/api/v1/admin/companies") != 403 || authAccess(a, access, "/api/v1/customer/me") != 403 {
				t.Fatal("platform/support audience escaped")
			}
			switch change {
			case "logout":
				if authCall(a.logout, refreshInput{refresh}).Code != 200 {
					t.Fatal("logout failed")
				}
			case "parent-expiry":
				if err := a.redis.ExpireAt(t.Context(), "authsession:"+parent.SessionID, time.Now().Add(-time.Second)).Err(); err != nil {
					t.Fatal(err)
				}
			default:
				if _, err := a.db.Exec(t.Context(), change); err != nil {
					t.Fatal(err)
				}
			}
			if authAccess(a, support, "/api/v1/company") != 401 {
				t.Fatal("support outlived platform/session revocation")
			}
		})
	}
}

func TestAuthLegacyRejectionAndGuestIsolation(t *testing.T) {
	a, user, company := authFixture(t)
	var customer string
	if err := a.db.QueryRow(t.Context(), "INSERT INTO customers(company_id) VALUES($1) RETURNING id", company).Scan(&customer); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.revokeUserSessions(httptest.NewRequest("POST", "/", nil), customer) })
	for _, role := range []string{"company_owner", "customer"} {
		subject, path := user, "/api/v1/auth/me"
		if role == "customer" {
			subject, path = customer, "/api/v1/customer/me"
		}
		legacy, _ := a.signJWT(tokenClaims{Subject: subject, CompanyID: company, Role: role, Audience: authAudience(role), ExpiresAt: time.Now().Add(time.Minute).Unix()})
		if authAccess(a, legacy, path) != 401 {
			t.Fatal("nonrevocable legacy JWT accepted")
		}
		refresh := "legacy-" + subject
		hash := tokenHash(refresh)
		raw, _ := json.Marshal(sessionData{UserID: subject, CompanyID: company, Role: role, SessionID: hash})
		if err := a.redis.Set(t.Context(), "refresh:"+hash, raw, time.Minute).Err(); err != nil {
			t.Fatal(err)
		}
		if err := a.redis.SAdd(t.Context(), "sessions:"+subject, hash).Err(); err != nil {
			t.Fatal(err)
		}
		if role != "customer" {
			// Employee password changes do not call revokeUserSessions. Legacy
			// refresh must never adopt the replacement password's fingerprint.
			if _, err := a.db.Exec(t.Context(), "UPDATE users SET password_hash='replacement-hash' WHERE id=$1", subject); err != nil {
				t.Fatal(err)
			}
		}
		w := authCall(a.refresh, refreshInput{refresh})
		if w.Code != 401 {
			t.Fatalf("legacy refresh accepted: %d", w.Code)
		}
		issueRequest := httptest.NewRequest("POST", "/", nil)
		if role == "customer" {
			issueRequest = issueRequest.WithContext(context.WithValue(issueRequest.Context(), authKey("credentialVersion"), customerPINCredentialVersion("fixture-pin-hash")))
		}
		access, _, err := a.issueTokens(issueRequest, subject, company, role)
		if err != nil {
			t.Fatal(err)
		}
		if authAccess(a, access, path) != 204 {
			t.Fatal("fresh access rejected")
		}
		if role == "customer" {
			if authAccess(a, access, "/api/v1/auth/me") != 403 || authAccess(a, access, "/api/v1/admin/companies") != 403 {
				t.Fatal("guest audience escaped")
			}
			if _, err := a.db.Exec(t.Context(), "UPDATE customers SET company_id=gen_random_uuid() WHERE id=$1", customer); err != nil {
				t.Fatal(err)
			}
			if authAccess(a, access, path) != 401 {
				t.Fatal("customer tenant reassignment ignored")
			}
		} else if authAccess(a, access, "/api/v1/customer/me") != 403 || authAccess(a, access, "/api/v1/admin/companies") != 403 {
			t.Fatal("business audience escaped")
		}
	}
}

type authRedisHook struct {
	process func(context.Context, redis.Cmder, redis.ProcessHook) error
}

func (h authRedisHook) DialHook(next redis.DialHook) redis.DialHook {
	return func(ctx context.Context, network, addr string) (net.Conn, error) { return next(ctx, network, addr) }
}
func (h authRedisHook) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}
func (h authRedisHook) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error { return h.process(ctx, cmd, next) }
}

func TestAuthResetRedisFailureRollsBackSQLUpdate(t *testing.T) {
	a, user, _ := authFixture(t)
	key := "password-reset:" + tokenHash(user)
	if err := a.redis.Set(t.Context(), key, resetCredentialJSONForTest(t, a, user), time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	working := a.redis
	failing := redis.NewClient(working.Options())
	defer failing.Close()
	revocationAttempted := false
	failing.AddHook(authRedisHook{process: func(ctx context.Context, cmd redis.Cmder, next redis.ProcessHook) error {
		if cmd.Name() == "evalsha" && cmd.Args()[1] == revokeAllAuthSessions.Hash() {
			revocationAttempted = true
			return errors.New("injected revocation outage")
		}
		return next(ctx, cmd)
	}})
	a.redis = failing
	w := authCall(a.resetPassword, resetPasswordInput{user, "valid-new-password"})
	a.redis = working
	if w.Code != 503 || !revocationAttempted {
		t.Fatal("reset did not fail at revocation after SQL update")
	}
	var hash string
	if err := a.db.QueryRow(t.Context(), "SELECT password_hash FROM users WHERE id=$1", user).Scan(&hash); err != nil || hash != "test-hash" {
		t.Fatal("Redis failure committed password update")
	}
	if authCall(a.resetPassword, resetPasswordInput{user, "valid-new-password"}).Code != 410 {
		t.Fatal("failed reset restored consumed token")
	}
}

func TestAuthResetDBFailureBurnsTokenWithoutChangingPassword(t *testing.T) {
	a, user, _ := authFixture(t)
	if _, err := a.db.Exec(t.Context(), "ALTER TABLE users ADD CONSTRAINT reject_new_password CHECK(password_hash='test-hash')"); err != nil {
		t.Fatal(err)
	}
	key := "password-reset:" + tokenHash(user)
	if err := a.redis.Set(t.Context(), key, resetCredentialJSONForTest(t, a, user), time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	if w := authCall(a.resetPassword, resetPasswordInput{user, "valid-new-password"}); w.Code != 500 {
		t.Fatalf("DB failure: %d", w.Code)
	}
	if authCall(a.resetPassword, resetPasswordInput{user, "valid-new-password"}).Code != 410 {
		t.Fatal("failed reset token was restored")
	}
	var hash string
	if err := a.db.QueryRow(t.Context(), "SELECT password_hash FROM users WHERE id=$1", user).Scan(&hash); err != nil || hash != "test-hash" {
		t.Fatal("failed reset changed password")
	}
}

func TestAuthEmployeePasswordChangeRevokesCurrentCredentials(t *testing.T) {
	a, user, company := authFixture(t)
	access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(t.Context(), "UPDATE users SET password_hash='replacement-hash' WHERE id=$1", user); err != nil {
		t.Fatal(err)
	}
	if authAccess(a, access, "/api/v1/auth/me") != 401 || authCall(a.refresh, refreshInput{refresh}).Code != 401 {
		t.Fatal("employee password change left credentials usable")
	}
}

func TestAuthRedisOutageDeniesSessions(t *testing.T) {
	a, user, company := authFixture(t)
	access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	working := a.redis
	a.redis = redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1, DialTimeout: 20 * time.Millisecond})
	defer func() { a.redis.Close(); a.redis = working }()
	if authAccess(a, access, "/api/v1/auth/me") != 503 {
		t.Fatal("outage allowed access")
	}
	if authCall(a.refresh, refreshInput{refresh}).Code != 503 {
		t.Fatal("outage allowed refresh")
	}
	if authCall(a.logout, refreshInput{refresh}).Code != 503 {
		t.Fatal("outage reported successful logout")
	}
	if authCall(a.resetPassword, resetPasswordInput{user, "valid-new-password"}).Code != 503 {
		t.Fatal("outage allowed reset")
	}
}
