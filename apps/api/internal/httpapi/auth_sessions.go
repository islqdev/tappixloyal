package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/redis/go-redis/v9"
)

var errInvalidSession = errors.New("invalid session")

// Keep wallet generations in the persisted record, never in the client JWT.
type authSessionRecord struct {
	sessionData
	WalletBindings map[string]string `json:"walletBindings,omitempty"`
}

func (s authSessionRecord) validWalletBindings() bool {
	return s.Role != "customer" || s.WalletProof == nil ||
		(s.CredentialVersion != "" && s.WalletBindings[s.UserID] == s.CredentialVersion)
}

func authCredentialVersion(hash string, epoch int64) string {
	return tokenHash("auth-epoch:" + strconv.FormatInt(epoch, 10) + ":" + hash)
}

func customerPINCredentialVersion(hash string) string {
	return tokenHash("customer-pin:" + hash)
}

// Rotation and publication share one Redis operation: neither a competing
// refresh nor revocation can leave a second live refresh credential.
var publishAuthSession = redis.NewScript(`
if ARGV[1] ~= '' then
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if ARGV[6] == '1' and redis.call('EXISTS', KEYS[2]) == 0 then return 0 end
end
if ARGV[7] ~= '' and redis.call('GET', KEYS[6]) ~= ARGV[7] then return 0 end
if ARGV[1] ~= '' then
  local ttl = redis.call('TTL', KEYS[1])
  local session = cjson.decode(ARGV[2])
  local logout = cjson.encode({userId=session.userId, sessionId=session.sessionId})
  if ttl > 0 then redis.call('SET', KEYS[7], logout, 'EX', math.min(ttl, 900)) end
end
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[4])
redis.call('SET', KEYS[3], ARGV[2], 'EX', ARGV[4])
redis.call('SET', KEYS[5], ARGV[3], 'EX', ARGV[4])
redis.call('SADD', KEYS[4], ARGV[5])
if redis.call('TTL', KEYS[4]) < tonumber(ARGV[4]) then redis.call('EXPIRE', KEYS[4], ARGV[4]) end
if ARGV[1] ~= '' then redis.call('DEL', KEYS[1]) end
return 1
`)

var revokeAuthSession = redis.NewScript(`
local raw = redis.call('GET', KEYS[2])
if not raw then raw = redis.call('GET', 'refresh:' .. ARGV[1]) end
if not raw then
  redis.call('SREM', KEYS[1], ARGV[1])
  return 0
end
local session = cjson.decode(raw)
if session.userId ~= ARGV[2] then return 0 end
if session.refreshHash then redis.call('DEL', 'refresh:' .. session.refreshHash) end
redis.call('DEL', KEYS[2], KEYS[3], 'refresh:' .. ARGV[1])
redis.call('SREM', KEYS[1], ARGV[1])
return 1
`)

var revokeAllAuthSessions = redis.NewScript(`
local ids = redis.call('SMEMBERS', KEYS[1])
for _, id in ipairs(ids) do
  local raw = redis.call('GET', 'authsession:' .. id)
  if raw then
    local session = cjson.decode(raw)
    redis.call('DEL', 'refresh:' .. session.refreshHash)
  end
  redis.call('DEL', 'authsession:' .. id, 'refresh:' .. id, 'sessionmeta:' .. id)
end
redis.call('DEL', KEYS[1])
return 1
`)

func authAudience(role string) string {
	if role == "customer" {
		return "guest"
	}
	if role == "super_admin" {
		return "platform"
	}
	return "business"
}

// Membership is authoritative for the selected workspace, which need not be
// users.company_id. User status and platform privileges remain global.
func (a *api) currentSessionIdentity(ctx context.Context, session sessionData) (string, string, error) {
	if session.Role != "super_admin" {
		expected, ok := session.CompanyEpochs[session.CompanyID]
		if !ok {
			return "", "", errInvalidSession
		}
		var epoch int64
		if err := a.db.QueryRow(ctx, `SELECT auth_epoch FROM companies WHERE id=$1 AND status='active' AND deleted_at IS NULL`, session.CompanyID).Scan(&epoch); err != nil {
			return "", "", err
		}
		if epoch != expected {
			return "", "", errInvalidSession
		}
	}
	if session.Role == "customer" {
		var id string
		if session.WalletProof == nil {
			var pinHash string
			err := a.db.QueryRow(ctx, `SELECT cu.id,coalesce(cu.pin_hash,'') FROM customers cu JOIN companies c ON c.id=cu.company_id WHERE cu.id=$1 AND cu.company_id=$2 AND cu.deleted_at IS NULL AND c.status='active' AND c.deleted_at IS NULL`, session.UserID, session.CompanyID).Scan(&id, &pinHash)
			if err != nil {
				return "", "", err
			}
			version := customerPINCredentialVersion(pinHash)
			if pinHash == "" || session.CredentialVersion == "" || session.CredentialVersion != version {
				return "", "", errInvalidSession
			}
			return "customer", version, nil
		}
		if err := a.db.QueryRow(ctx, `SELECT cu.id FROM customers cu JOIN companies c ON c.id=cu.company_id WHERE cu.id=$1 AND cu.company_id=$2 AND cu.deleted_at IS NULL AND c.status='active' AND c.deleted_at IS NULL`, session.UserID, session.CompanyID).Scan(&id); err != nil {
			return "", "", err
		}
		proof := session.WalletProof
		var linkedAt time.Time
		var err error
		switch proof.Provider {
		case "email":
			err = a.db.QueryRow(ctx, `SELECT verified_at FROM customer_verified_emails WHERE company_id=$1 AND customer_id=$2 AND email=$3`, session.CompanyID, session.UserID, proof.Value).Scan(&linkedAt)
		case "telegram":
			telegramID, parseErr := strconv.ParseInt(proof.Value, 10, 64)
			if parseErr != nil || telegramID <= 0 {
				return "", "", errInvalidSession
			}
			err = a.db.QueryRow(ctx, `SELECT linked_at FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2 AND telegram_user_id=$3`, session.CompanyID, session.UserID, telegramID).Scan(&linkedAt)
		default:
			return "", "", errInvalidSession
		}
		if err != nil {
			return "", "", err
		}
		// Pin the channel binding, not just its value: relinking the same
		// address must not revive sessions issued before it was removed.
		version := guestBindingVersion(proof, linkedAt)
		if session.CredentialVersion != "" && session.CredentialVersion != version {
			return "", "", errInvalidSession
		}
		return "customer", version, nil
	}
	var userRole, hash string
	var epoch int64
	err := a.db.QueryRow(ctx, `SELECT role,password_hash,auth_epoch FROM users WHERE id=$1 AND status='active' AND deleted_at IS NULL`, session.UserID).Scan(&userRole, &hash, &epoch)
	if err != nil {
		return "", "", err
	}
	version := authCredentialVersion(hash, epoch)
	if session.CredentialVersion != "" && session.CredentialVersion != version {
		return "", "", errInvalidSession
	}
	if session.Role == "super_admin" {
		if userRole != "super_admin" || session.CompanyID != "" {
			return "", "", errInvalidSession
		}
		return "super_admin", version, nil
	}
	var membership string
	err = a.db.QueryRow(ctx, `SELECT m.role FROM company_memberships m JOIN companies c ON c.id=m.company_id WHERE m.user_id=$1 AND m.company_id=$2 AND m.status='active' AND c.status='active' AND c.deleted_at IS NULL`, session.UserID, session.CompanyID).Scan(&membership)
	if err != nil {
		return "", "", err
	}
	switch membership {
	case "owner", "admin":
		return "company_owner", version, nil
	case "manager", "staff":
		return "employee", version, nil
	default:
		return "", "", errInvalidSession
	}
}

func (a *api) issueTokens(r *http.Request, userID, companyID, role string) (string, string, error) {
	session := sessionData{UserID: userID, CompanyID: companyID, Role: role}
	if role == "customer" {
		session.WalletProof, _ = r.Context().Value(authKey("guestWalletProof")).(*guestWalletProof)
		if session.WalletProof == nil {
			session.CredentialVersion, _ = r.Context().Value(authKey("credentialVersion")).(string)
		}
	}
	parent := identity(r)
	if parent.Subject != "" {
		if parent.Subject != userID || parent.SessionID == "" || parent.SupportSessionID != "" {
			return "", "", errInvalidSession
		}
		raw, err := a.redis.Get(r.Context(), "authsession:"+parent.SessionID).Bytes()
		if err != nil {
			return "", "", err
		}
		var source sessionData
		if json.Unmarshal(raw, &source) != nil || source.UserID != userID || authAudience(source.Role) != authAudience(role) {
			return "", "", errInvalidSession
		}
		if _, _, err := a.currentSessionIdentity(r.Context(), source); err != nil {
			return "", "", err
		}
		session.CredentialVersion = source.CredentialVersion
		r = r.WithContext(context.WithValue(r.Context(), authKey("parentSessionRaw"), string(raw)))
	}
	var epochErr error
	session.CompanyEpochs, epochErr = a.captureCompanyEpochs(r.Context(), session)
	if epochErr != nil {
		return "", "", epochErr
	}
	if role == "customer" {
		if expected, ok := r.Context().Value(authKey("guestLoginVersion")).(*guestLoginVersion); ok {
			if expected == nil || expected.BindingVersion == "" || session.WalletProof == nil || session.CompanyEpochs[companyID] != expected.CompanyEpoch {
				return "", "", errInvalidSession
			}
			// Identity validation and publication both recheck this original
			// version instead of adopting a binding created after issuance.
			session.CredentialVersion = expected.BindingVersion
		}
	}
	if role != "customer" {
		// Pin the password and MFA epoch checked at login, not a newer identity
		// that could have changed while credentials were being verified.
		if version, ok := r.Context().Value(authKey("credentialVersion")).(string); ok {
			session.CredentialVersion = version
		}
		var err error
		session.Role, session.CredentialVersion, err = a.currentSessionIdentity(r.Context(), session)
		if err != nil {
			return "", "", err
		}
	} else {
		var err error
		_, session.CredentialVersion, err = a.currentSessionIdentity(r.Context(), session)
		if err != nil {
			return "", "", err
		}
	}
	return a.publishSession(r, session, "", "")
}

func (a *api) publishSession(r *http.Request, session sessionData, oldHash, oldRaw string) (string, string, error) {
	record := authSessionRecord{sessionData: session}
	parentRaw, _ := r.Context().Value(authKey("parentSessionRaw")).(string)
	if session.Role == "customer" && session.WalletProof != nil {
		sourceRaw := oldRaw
		if sourceRaw == "" {
			sourceRaw = parentRaw
		}
		if sourceRaw != "" {
			var source authSessionRecord
			if json.Unmarshal([]byte(sourceRaw), &source) != nil || !source.validWalletBindings() {
				return "", "", errInvalidSession
			}
			record.WalletBindings = source.WalletBindings
		} else {
			var err error
			record.WalletBindings, err = a.captureGuestBindings(r.Context(), session.WalletProof)
			if err != nil {
				return "", "", err
			}
		}
		// Also reject an anchor that changed between identity validation and
		// snapshot capture. Refresh must never capture new generations.
		if !record.validWalletBindings() {
			return "", "", errInvalidSession
		}
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	refresh := base64.RawURLEncoding.EncodeToString(buf)
	hash := tokenHash(refresh)
	if session.SessionID == "" {
		session.SessionID = hash
	}
	oldVersion := session.Version
	session.Version, session.RefreshHash = 1, hash
	claims := tokenClaims{Subject: session.UserID, CompanyID: session.CompanyID, Role: session.Role, Audience: authAudience(session.Role), SessionID: session.SessionID, ExpiresAt: time.Now().Add(15 * time.Minute).Unix()}
	access, err := a.signJWT(claims)
	if err != nil {
		return "", "", err
	}
	record.sessionData = session
	raw, _ := json.Marshal(record)
	meta, _ := json.Marshal(map[string]any{"id": session.SessionID, "createdAt": time.Now().UTC(), "userAgent": r.UserAgent(), "ip": clientIP(r)})
	ttl := 30 * 24 * time.Hour
	if session.Role == "customer" {
		ttl = 90 * 24 * time.Hour
	}
	result, err := publishAuthSession.Run(r.Context(), a.redis, []string{"refresh:" + oldHash, "authsession:" + session.SessionID, "refresh:" + hash, "sessions:" + session.UserID, "sessionmeta:" + session.SessionID, "authsession:" + identity(r).SessionID, "authlogout:" + oldHash}, oldRaw, raw, meta, int64(ttl.Seconds()), session.SessionID, oldVersion, parentRaw).Int()
	if err != nil {
		return "", "", err
	}
	if result != 1 {
		return "", "", errInvalidSession
	}
	return access, refresh, nil
}

func (a *api) validateAccessSession(ctx context.Context, claims *tokenClaims) error {
	// Legacy JWTs have no revocable identity and require a new login.
	if claims.SessionID == "" {
		return errInvalidSession
	}
	raw, err := a.redis.Get(ctx, "authsession:"+claims.SessionID).Bytes()
	if err != nil {
		return err
	}
	var record authSessionRecord
	if json.Unmarshal(raw, &record) != nil || !record.validWalletBindings() {
		return errInvalidSession
	}
	session := record.sessionData
	if session.UserID != claims.Subject || session.SessionID != claims.SessionID {
		return errInvalidSession
	}
	if session.CredentialVersion == "" {
		return errInvalidSession
	}
	if claims.SupportSessionID != "" {
		if claims.Audience != "support" || session.Role != "super_admin" {
			return errInvalidSession
		}
	} else if session.CompanyID != claims.CompanyID || authAudience(session.Role) != claims.Audience {
		return errInvalidSession
	}
	role, _, err := a.currentSessionIdentity(ctx, session)
	if err != nil {
		return err
	}
	if claims.SupportSessionID == "" {
		claims.Role = role
		claims.WalletProof = session.WalletProof
		claims.CompanyEpochs = session.CompanyEpochs
	}
	return nil
}

func invalidAuthIdentity(err error) bool {
	return errors.Is(err, pgx.ErrNoRows) || errors.Is(err, redis.Nil) || errors.Is(err, errInvalidSession)
}

func authUnavailable(w http.ResponseWriter) {
	fail(w, http.StatusServiceUnavailable, "AUTH_UNAVAILABLE", "Authentication temporarily unavailable")
}

func (a *api) revokeSession(ctx context.Context, userID, sessionID string) (bool, error) {
	n, err := revokeAuthSession.Run(ctx, a.redis, []string{"sessions:" + userID, "authsession:" + sessionID, "sessionmeta:" + sessionID}, sessionID, userID).Int()
	return n == 1, err
}
