package httpapi

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

type loginInput struct {
	Email        string `json:"email"`
	Password     string `json:"password"`
	MFAChallenge string `json:"mfaChallenge"`
	MFACode      string `json:"mfaCode"`
}
type refreshInput struct {
	RefreshToken string `json:"refreshToken"`
}
type tokenClaims struct {
	CompanyEpochs    map[string]int64  `json:"-"`
	WalletProof      *guestWalletProof `json:"-"`
	Subject          string            `json:"sub"`
	CompanyID        string            `json:"companyId"`
	Role             string            `json:"role"`
	Audience         string            `json:"aud"`
	SupportSessionID string            `json:"supportSessionId,omitempty"`
	SessionID        string            `json:"sid,omitempty"`
	ExpiresAt        int64             `json:"exp"`
}
type sessionData struct {
	CompanyEpochs     map[string]int64  `json:"companyEpochs,omitempty"`
	WalletProof       *guestWalletProof `json:"walletProof,omitempty"`
	UserID            string            `json:"userId"`
	CompanyID         string            `json:"companyId"`
	Role              string            `json:"role"`
	SessionID         string            `json:"sessionId"`
	RefreshHash       string            `json:"refreshHash,omitempty"`
	CredentialVersion string            `json:"credentialVersion,omitempty"`
	Version           int               `json:"version,omitempty"`
}
type authKey string

const identityKey authKey = "identity"

func (a *api) login(w http.ResponseWriter, r *http.Request) {
	var in loginInput
	if !decode(w, r, &in) {
		return
	}
	var userID, firstName, lastName, role, hash string
	var mfaEnabled bool
	var authEpoch int64
	var mfaSecret *string
	var nullableCompany *string
	err := a.db.QueryRow(r.Context(), `SELECT u.id,u.company_id,u.first_name,u.last_name,u.role,u.password_hash,u.mfa_enabled,u.mfa_secret,u.auth_epoch FROM users u LEFT JOIN companies c ON c.id=u.company_id WHERE lower(u.email)=lower($1) AND u.status='active' AND u.deleted_at IS NULL AND (u.role='super_admin' OR c.status='active')`, strings.TrimSpace(in.Email)).Scan(&userID, &nullableCompany, &firstName, &lastName, &role, &hash, &mfaEnabled, &mfaSecret, &authEpoch)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 401, "INVALID_CREDENTIALS", "Неверный email или пароль")
		return
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось выполнить вход")
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(in.Password)) != nil {
		fail(w, 401, "INVALID_CREDENTIALS", "Неверный email или пароль")
		return
	}
	companyID := ""
	if nullableCompany != nil {
		companyID = *nullableCompany
	}
	if mfaEnabled {
		// Validate the code before consuming the one-time challenge. Previously a
		// mistyped digit destroyed the challenge, so the next correct code could
		// never succeed and the UI appeared to loop back to login.
		if in.MFAChallenge == "" || mfaSecret == nil || !a.validMFACode(*mfaSecret, in.MFACode, time.Now()) || !a.consumeMFAChallenge(r, in.MFAChallenge, userID) {
			challenge := a.createMFAChallenge(r, userID)
			write(w, 200, envelope{Success: true, Data: map[string]any{"mfaRequired": true, "mfaChallenge": challenge}})
			return
		}
	}
	r = r.WithContext(context.WithValue(r.Context(), authKey("credentialVersion"), authCredentialVersion(hash, authEpoch)))
	access, refresh, err := a.issueTokens(r, userID, companyID, role)
	if err != nil {
		fail(w, 500, "TOKEN_ERROR", "Не удалось создать сессию")
		return
	}
	issued, _ := a.verifyJWT(access)
	role = issued.Role
	_, _ = a.db.Exec(r.Context(), `UPDATE users SET last_login_at=now() WHERE id=$1`, userID)
	a.setSessionCookies(w, access, refresh, role)
	write(w, 200, envelope{Success: true, Data: map[string]any{"accessToken": access, "refreshToken": refresh, "mfaRequired": false, "mfaSetupRequired": role == "super_admin" && !mfaEnabled, "user": map[string]string{"id": userID, "companyId": companyID, "firstName": firstName, "lastName": lastName, "role": role}}})
}

func (a *api) refresh(w http.ResponseWriter, r *http.Request) {
	var in refreshInput
	_ = json.NewDecoder(r.Body).Decode(&in)
	if in.RefreshToken == "" {
		prefix := sessionCookiePrefix(r.URL.Query().Get("aud"))
		if c, err := r.Cookie(prefix + "_refresh"); err == nil {
			in.RefreshToken = c.Value
		}
	}
	if in.RefreshToken == "" {
		fail(w, 401, "INVALID_REFRESH_TOKEN", "Сессия истекла, войдите снова")
		return
	}
	key := "refresh:" + tokenHash(in.RefreshToken)
	raw, err := a.redis.Get(r.Context(), key).Bytes()
	if err != nil {
		if !invalidAuthIdentity(err) {
			authUnavailable(w)
			return
		}
		fail(w, 401, "INVALID_REFRESH_TOKEN", "Сессия истекла, войдите снова")
		return
	}
	var session sessionData
	if json.Unmarshal(raw, &session) != nil || session.Version != 1 || session.SessionID == "" || ((session.Role != "customer" || session.WalletProof != nil) && session.CredentialVersion == "") {
		fail(w, 401, "INVALID_REFRESH_TOKEN", "Сессия повреждена")
		return
	}
	// Cookie refreshes must stay in their selected audience.
	if cookie, e := r.Cookie(sessionCookiePrefix(r.URL.Query().Get("aud")) + "_refresh"); e == nil && cookie.Value == in.RefreshToken && sessionCookiePrefix(session.Role) != sessionCookiePrefix(r.URL.Query().Get("aud")) {
		fail(w, 401, "INVALID_REFRESH_TOKEN", "Invalid session audience")
		return
	}
	session.Role, session.CredentialVersion, err = a.currentSessionIdentity(r.Context(), session)
	if err != nil {
		if invalidAuthIdentity(err) {
			fail(w, 401, "INVALID_REFRESH_TOKEN", "Session is no longer active")
		} else {
			authUnavailable(w)
		}
		return
	}
	access, refresh, err := a.publishSession(r, session, tokenHash(in.RefreshToken), string(raw))
	if err != nil {
		if invalidAuthIdentity(err) {
			fail(w, 401, "INVALID_REFRESH_TOKEN", "Session is no longer active")
		} else {
			authUnavailable(w)
		}
		return
	}
	a.setSessionCookies(w, access, refresh, session.Role)
	if session.Role == "customer" {
		write(w, 200, envelope{Success: true, Data: map[string]bool{"authenticated": true}})
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]string{"accessToken": access, "refreshToken": refresh}})
}

func (a *api) logout(w http.ResponseWriter, r *http.Request) {
	var in refreshInput
	_ = json.NewDecoder(r.Body).Decode(&in)
	if in.RefreshToken == "" {
		prefix := sessionCookiePrefix(r.URL.Query().Get("aud"))
		if c, err := r.Cookie(prefix + "_refresh"); err == nil {
			in.RefreshToken = c.Value
		}
	}
	if in.RefreshToken != "" {
		hash := tokenHash(in.RefreshToken)
		raw, err := a.redis.Get(r.Context(), "refresh:"+hash).Bytes()
		if invalidAuthIdentity(err) {
			raw, err = a.redis.Get(r.Context(), "authlogout:"+hash).Bytes()
		}
		if err != nil && !invalidAuthIdentity(err) {
			authUnavailable(w)
			return
		}
		if err == nil {
			var session sessionData
			if json.Unmarshal(raw, &session) != nil || session.UserID == "" {
				authUnavailable(w)
				return
			}
			if session.SessionID == "" {
				session.SessionID = hash
			}
			if _, err = a.revokeSession(r.Context(), session.UserID, session.SessionID); err != nil {
				authUnavailable(w)
				return
			}
		}
	}
	// The stable ID also handles access-only logout and a refresh that raced
	// with logout after the browser sent its previous refresh credential.
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if token == "" {
		if c, err := r.Cookie(sessionCookiePrefix(r.URL.Query().Get("aud")) + "_access"); err == nil {
			token = c.Value
		}
	}
	if claims, err := a.verifyJWT(token); err == nil && claims.SessionID != "" {
		if _, err = a.revokeSession(r.Context(), claims.Subject, claims.SessionID); err != nil {
			authUnavailable(w)
			return
		}
	}
	a.clearSessionCookies(w, r.URL.Query().Get("aud"))
	write(w, 200, envelope{Success: true, Data: map[string]bool{"loggedOut": true}})
}

func (a *api) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := r.Header.Get("Authorization")
		token := ""
		if strings.HasPrefix(header, "Bearer ") {
			token = strings.TrimPrefix(header, "Bearer ")
		} else if strings.HasPrefix(r.URL.Path, "/api/v1/admin/") || r.URL.Path == "/api/v1/audit" || r.URL.Query().Get("aud") == "platform" {
			if c, err := r.Cookie("tappix_platform_access"); err == nil {
				token = c.Value
			}
		} else if strings.HasPrefix(r.URL.Path, "/api/v1/customer/") {
			if c, err := r.Cookie("tappix_guest_access"); err == nil {
				token = c.Value
			}
		} else if c, err := r.Cookie("tappix_access"); err == nil {
			token = c.Value
		}
		if token == "" {
			fail(w, 401, "AUTH_REQUIRED", "Войдите в систему")
			return
		}
		claims, err := a.verifyJWT(token)
		if err != nil {
			fail(w, 401, "INVALID_ACCESS_TOKEN", "Сессия недействительна")
			return
		}
		guestRoute := strings.HasPrefix(r.URL.Path, "/api/v1/customer/")
		if guestRoute {
			w.Header().Set("Cache-Control", "no-store")
		}
		adminRoute := strings.HasPrefix(r.URL.Path, "/api/v1/admin/") || r.URL.Path == "/api/v1/audit"
		if guestRoute && claims.Audience != "guest" {
			fail(w, 403, "INVALID_AUDIENCE", "Эта сессия не предназначена для карты клиента")
			return
		}
		if !guestRoute && claims.Audience == "guest" {
			fail(w, 403, "INVALID_AUDIENCE", "Клиентская сессия не даёт доступ к кабинету бизнеса")
			return
		}
		if adminRoute && claims.Audience != "platform" {
			fail(w, 403, "INVALID_AUDIENCE", "Требуется сессия платформы")
			return
		}
		if err := a.validateAccessSession(r.Context(), &claims); err != nil {
			if invalidAuthIdentity(err) {
				fail(w, 401, "INVALID_ACCESS_TOKEN", "Session is no longer active")
			} else {
				authUnavailable(w)
			}
			return
		}
		if guestRoute && !a.selectGuestCard(w, r, &claims) {
			return
		}
		if adminRoute && claims.Role == "super_admin" {
			var mfaEnabled bool
			if a.db.QueryRow(r.Context(), `SELECT mfa_enabled FROM users WHERE id=$1 AND status='active'`, claims.Subject).Scan(&mfaEnabled) != nil || !mfaEnabled {
				fail(w, 403, "MFA_SETUP_REQUIRED", "Настройте MFA перед входом в Platform Console")
				return
			}
		}
		if claims.Role != "super_admin" {
			var active bool
			if a.db.QueryRow(r.Context(), `SELECT status='active' FROM companies WHERE id=$1 AND deleted_at IS NULL`, claims.CompanyID).Scan(&active) != nil || !active {
				fail(w, 403, "COMPANY_BLOCKED", "Доступ компании приостановлен")
				return
			}
		}
		if claims.SupportSessionID != "" {
			var active bool
			_ = a.db.QueryRow(r.Context(), `SELECT s.revoked_at IS NULL AND s.expires_at>now() AND s.company_auth_epoch=c.auth_epoch AND c.status='active' AND c.deleted_at IS NULL FROM support_sessions s JOIN companies c ON c.id=s.company_id WHERE s.id=$1 AND s.actor_id=$2 AND s.company_id=$3`, claims.SupportSessionID, claims.Subject, claims.CompanyID).Scan(&active)
			if !active {
				fail(w, 401, "SUPPORT_SESSION_EXPIRED", "Сессия поддержки завершена")
				return
			}
		}
		ctx := context.WithValue(r.Context(), identityKey, claims)
		captureTelemetryIdentity(r, claims)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
func (a *api) verifyJWT(token string) (tokenClaims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return tokenClaims{}, errors.New("invalid token")
	}
	unsigned := parts[0] + "." + parts[1]
	mac := hmac.New(sha256.New, a.jwtSecret)
	_, _ = mac.Write([]byte(unsigned))
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !hmac.Equal(signature, mac.Sum(nil)) {
		return tokenClaims{}, errors.New("invalid signature")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return tokenClaims{}, err
	}
	var claims tokenClaims
	if json.Unmarshal(payload, &claims) != nil || claims.Subject == "" || (claims.CompanyID == "" && claims.Role != "super_admin") || claims.ExpiresAt <= time.Now().Unix() {
		return tokenClaims{}, errors.New("expired token")
	}
	return claims, nil
}
func (a *api) me(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	// The token carries no name, so the panel had no way to render the signed-in
	// person after a reload. Read it from the user record instead.
	var firstName, lastName string
	err := a.db.QueryRow(r.Context(), `SELECT first_name,last_name FROM users WHERE id=$1 AND deleted_at IS NULL`, claims.Subject).Scan(&firstName, &lastName)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить профиль")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{
		"sub":       claims.Subject,
		"companyId": claims.CompanyID,
		"role":      claims.Role,
		"aud":       claims.Audience,
		"exp":       claims.ExpiresAt,
		"firstName": firstName,
		"lastName":  lastName,
	}})
}
func companyID(r *http.Request) string {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	return claims.CompanyID
}
func (a *api) requireRoles(next http.Handler, roles ...string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, _ := r.Context().Value(identityKey).(tokenClaims)
		for _, role := range roles {
			if claims.Role == role {
				next.ServeHTTP(w, r)
				return
			}
		}
		fail(w, 403, "FORBIDDEN", "Недостаточно прав для этой операции")
	})
}
func (a *api) requireModule(code string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, _ := r.Context().Value(identityKey).(tokenClaims)
		if claims.Role == "super_admin" {
			next.ServeHTTP(w, r)
			return
		}
		if !a.moduleIncluded(r.Context(), claims.CompanyID, code) {
			fail(w, 403, "PLAN_UPGRADE_REQUIRED", "Функция недоступна на текущем тарифе")
			return
		}
		var enabled bool
		err := a.db.QueryRow(r.Context(), `SELECT m.is_core OR coalesce(cm.enabled,false) FROM modules m LEFT JOIN company_modules cm ON cm.module_code=m.code AND cm.company_id=$1 WHERE m.code=$2`, claims.CompanyID, code).Scan(&enabled)
		if err != nil || !enabled {
			fail(w, 403, "MODULE_DISABLED", "Модуль не подключён к подписке")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *api) signJWT(claims tokenClaims) (string, error) {
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payloadRaw, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(payloadRaw)
	unsigned := header + "." + payload
	mac := hmac.New(sha256.New, a.jwtSecret)
	_, _ = mac.Write([]byte(unsigned))
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}
func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
