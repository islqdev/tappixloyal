package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

func TestMFAEnrollmentRevokesOldSessions(t *testing.T) {
	a, user, _ := authFixture(t)
	secret := generateTOTPSecret()
	if _, err := a.db.Exec(t.Context(), `UPDATE users SET role='super_admin',company_id=NULL,mfa_secret=$2 WHERE id=$1`, user, secret); err != nil {
		t.Fatal(err)
	}
	before, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, "", "super_admin")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := a.redis.Get(t.Context(), "refresh:"+tokenHash(refresh)).Bytes()
	if err != nil {
		t.Fatal(err)
	}
	var stale sessionData
	if err = json.Unmarshal(raw, &stale); err != nil {
		t.Fatal(err)
	}
	enable := httptest.NewRequest("POST", "/api/v1/auth/mfa/enable?aud=platform", strings.NewReader(`{"code":"`+totpCode(secret, time.Now().Unix()/30)+`"}`))
	enable.Header.Set("Authorization", "Bearer "+before)
	w := httptest.NewRecorder()
	a.authenticate(a.requireRoles(http.HandlerFunc(a.mfaEnable), "super_admin")).ServeHTTP(w, enable)
	if w.Code != 200 {
		t.Fatalf("enable: %d", w.Code)
	}
	if code := authAccess(a, before, "/api/v1/admin/dashboard", "super_admin"); code != 401 {
		t.Fatalf("old session accepted: %d", code)
	}
	if code := authCall(a.refresh, refreshInput{RefreshToken: refresh}).Code; code != 401 {
		t.Fatalf("old refresh accepted: %d", code)
	}
	// Durable invalidation must still hold if a racing refresh republishes old data.
	if _, _, err = a.currentSessionIdentity(t.Context(), stale); !invalidAuthIdentity(err) {
		t.Fatal("stale credential generation accepted")
	}
	lateAccess, lateRefresh, err := a.publishSession(httptest.NewRequest("POST", "/", nil), stale, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if authAccess(a, lateAccess, "/api/v1/admin/dashboard", "super_admin") != 401 || authCall(a.refresh, refreshInput{RefreshToken: lateRefresh}).Code != 401 {
		t.Fatal("late refresh resurrected pre-MFA session")
	}
	loginRace := httptest.NewRequest("POST", "/", nil)
	loginRace = loginRace.WithContext(context.WithValue(loginRace.Context(), authKey("credentialVersion"), stale.CredentialVersion))
	if _, _, err = a.issueTokens(loginRace, user, "", "super_admin"); !invalidAuthIdentity(err) {
		t.Fatal("login with stale MFA snapshot succeeded")
	}
	for _, cookie := range w.Result().Cookies() {
		if cookie.MaxAge != -1 {
			t.Fatal("MFA change retained session cookie")
		}
	}
	if !strings.Contains(w.Body.String(), `"reauthenticationRequired":true`) {
		t.Fatal("missing reauthentication instruction")
	}

	// The legitimate recovery path is a password login followed by a real TOTP.
	hash, err := bcrypt.GenerateFromPassword([]byte("isolated-password"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.Exec(t.Context(), `UPDATE users SET email='mfa@example.test',password_hash=$2 WHERE id=$1`, user, string(hash)); err != nil {
		t.Fatal(err)
	}
	credentials := loginInput{Email: "mfa@example.test", Password: "isolated-password"}
	challengeResponse := authCall(a.login, credentials)
	var challenge struct {
		Data struct {
			MFAChallenge string `json:"mfaChallenge"`
			AccessToken  string `json:"accessToken"`
		} `json:"data"`
	}
	if err = json.Unmarshal(challengeResponse.Body.Bytes(), &challenge); err != nil {
		t.Fatal(err)
	}
	if challengeResponse.Code != 200 || challenge.Data.MFAChallenge == "" || challenge.Data.AccessToken != "" {
		t.Fatal("login did not require MFA")
	}
	credentials.MFAChallenge = challenge.Data.MFAChallenge
	credentials.MFACode = totpCode(secret, time.Now().Unix()/30)
	loginResponse := authCall(a.login, credentials)
	access := authCookie(loginResponse, "tappix_platform_access")
	if loginResponse.Code != 200 || access == "" || strings.Contains(loginResponse.Body.String(), "accessToken") || authAccess(a, access, "/api/v1/admin/dashboard", "super_admin") != 204 {
		t.Fatal("fresh MFA login rejected")
	}
}

func TestMFADisableRevokesSessionsWithoutRedisIndex(t *testing.T) {
	a, user, company := authFixture(t)
	secret := generateTOTPSecret()
	if _, err := a.db.Exec(t.Context(), `UPDATE users SET mfa_enabled=true,mfa_secret=$2 WHERE id=$1`, user, secret); err != nil {
		t.Fatal(err)
	}
	access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	if err = a.redis.Del(t.Context(), "sessions:"+user).Err(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/v1/auth/mfa/disable", strings.NewReader(`{"code":"`+totpCode(secret, time.Now().Unix()/30)+`"}`))
	r.Header.Set("Authorization", "Bearer "+access)
	w := httptest.NewRecorder()
	a.authenticate(http.HandlerFunc(a.mfaDisable)).ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("disable: %d", w.Code)
	}
	if authAccess(a, access, "/api/v1/auth/me") != 401 || authCall(a.refresh, refreshInput{RefreshToken: refresh}).Code != 401 {
		t.Fatal("unindexed session survived MFA change")
	}
	var epoch int64
	if err = a.db.QueryRow(t.Context(), `SELECT auth_epoch FROM users WHERE id=$1`, user).Scan(&epoch); err != nil || epoch != 1 {
		t.Fatalf("epoch=%d error=%v", epoch, err)
	}
	claims, err := a.verifyJWT(access)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		a.redis.Del(context.Background(), "authsession:"+claims.SessionID, "refresh:"+tokenHash(refresh), "sessionmeta:"+claims.SessionID)
	})
}

func TestMFAEnableSurvivesRedisCleanupFailure(t *testing.T) {
	a, user, company := authFixture(t)
	secret := generateTOTPSecret()
	if _, err := a.db.Exec(t.Context(), `UPDATE users SET mfa_secret=$2 WHERE id=$1`, user, secret); err != nil {
		t.Fatal(err)
	}
	access, refresh, err := a.issueTokens(httptest.NewRequest("POST", "/", nil), user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	// A wrong-type index makes the revocation Lua script fail while leaving
	// the live session and refresh record intact.
	if err = a.redis.Set(t.Context(), "sessions:"+user, "broken-index", time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/v1/auth/mfa/enable", strings.NewReader(`{"code":"`+totpCode(secret, time.Now().Unix()/30)+`"}`))
	r.Header.Set("Authorization", "Bearer "+access)
	w := httptest.NewRecorder()
	a.authenticate(http.HandlerFunc(a.mfaEnable)).ServeHTTP(w, r)
	if w.Code != 200 || authAccess(a, access, "/api/v1/auth/me") != 401 || authCall(a.refresh, refreshInput{RefreshToken: refresh}).Code != 401 {
		t.Fatal("cleanup failure bypassed durable invalidation")
	}
	claims, err := a.verifyJWT(access)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		a.redis.Del(context.Background(), "sessions:"+user, "authsession:"+claims.SessionID, "refresh:"+tokenHash(refresh), "sessionmeta:"+claims.SessionID)
	})
}

func TestAuthRejectsPreEpochCredentialFormat(t *testing.T) {
	a, user, company := authFixture(t)
	for _, version := range []string{"", tokenHash("test-hash")} {
		access, refresh, err := a.publishSession(httptest.NewRequest("POST", "/", nil), sessionData{UserID: user, CompanyID: company, Role: "company_owner", CredentialVersion: version}, "", "")
		if err != nil {
			t.Fatal(err)
		}
		if authAccess(a, access, "/api/v1/auth/me") != 401 || authCall(a.refresh, refreshInput{RefreshToken: refresh}).Code != 401 {
			t.Fatal("pre-epoch credentials survived upgrade")
		}
	}
}
