package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/mail"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

const resetMailPrefix = "password-reset-mail:v1:"
const resetMailCapacity = 1000
const resetMailPayloadSize = 2048 // Includes worst-case JSON escaping of a 254-byte address.

// Queue payloads are retained for at most 10 minutes. Credentials expire 30
// minutes after enqueue, so retries never extend a reset link's lifetime.
// SMTP acceptance and Redis acknowledgement cannot commit together: recovery
// may resend the same link, but the prepared marker prevents reminting it.
var resetMailKeys = []string{resetMailPrefix + "due", resetMailPrefix + "expires"}

// The due score is either the next attempt or the lease expiry. All mutations
// use Redis time and a lease nonce, so a restarted worker can reclaim work but
// a stale worker cannot acknowledge, requeue, or recreate its credentials.
const resetMailLua = `
local stamp = redis.call('TIME')
local now = tonumber(stamp[1]) * 1000 + math.floor(tonumber(stamp[2]) / 1000)
local prefix = '` + resetMailPrefix + `job:'
local function drop(id, revoke)
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
  redis.call('DEL', prefix .. id)
  if revoke then redis.call('DEL', 'password-reset:' .. id) end
end
local function reap()
  for _, id in ipairs(redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now)) do drop(id, true) end
end
local function owned(id, lease)
  return redis.call('HGET', prefix .. id, 'lease') == lease
    and tonumber(redis.call('ZSCORE', KEYS[1], id) or '0') > now
    and tonumber(redis.call('ZSCORE', KEYS[2], id) or '0') > now
end
`

var enqueueResetMail = redis.NewScript(resetMailLua + `
reap()
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('HSET', prefix .. ARGV[1], 'payload', ARGV[2], 'attempts', 0, 'created', now)
redis.call('PEXPIRE', prefix .. ARGV[1], 600000)
redis.call('ZADD', KEYS[1], now, ARGV[1])
redis.call('ZADD', KEYS[2], now + 600000, ARGV[1])
redis.call('PEXPIRE', KEYS[1], 660000)
redis.call('PEXPIRE', KEYS[2], 660000)
return 1
`)

var claimResetMail = redis.NewScript(resetMailLua + `
reap()
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now, 'LIMIT', 0, 1)
if #ids == 0 then return {} end
local id = ids[1]
local payload = redis.call('HGET', prefix .. id, 'payload')
local attempts = tonumber(redis.call('HGET', prefix .. id, 'attempts') or '3')
if not payload or attempts >= 3 then drop(id, true); return {} end
redis.call('HSET', prefix .. id, 'lease', ARGV[1], 'attempts', attempts + 1)
redis.call('ZADD', KEYS[1], now + 60000, id)
return {id, payload}
`)

var prepareResetMailToken = redis.NewScript(resetMailLua + `
if not owned(ARGV[1], ARGV[2]) then return 0 end
local key = 'password-reset:' .. ARGV[1]
if redis.call('HGET', prefix .. ARGV[1], 'prepared') ~= '1' then
  local deadline = tonumber(redis.call('HGET', prefix .. ARGV[1], 'created')) + 1800000
  redis.call('HSET', prefix .. ARGV[1], 'prepared', 1)
  redis.call('SET', key, ARGV[3], 'PXAT', deadline, 'NX')
end
if redis.call('GET', key) == ARGV[3] then return 1 end
return 0
`)

var finishResetMail = redis.NewScript(resetMailLua + `
if not owned(ARGV[1], ARGV[2]) then return 0 end
local attempts = tonumber(redis.call('HGET', prefix .. ARGV[1], 'attempts'))
if ARGV[3] == 'retry' and attempts < 3 then
  local delay = 30000
  if attempts > 1 then delay = 120000 end
  redis.call('HDEL', prefix .. ARGV[1], 'lease')
  redis.call('ZADD', KEYS[1], now + delay, ARGV[1])
else
  drop(ARGV[1], ARGV[3] ~= 'sent')
end
return 1
`)

type resetMailPayload struct {
	Email string `json:"email"`
	Token string `json:"token"`
}

type resetMailClaim struct {
	id, lease string
	payload   []byte
}

type passwordResetMailer struct {
	api  *api
	send func(context.Context, string, string, string) error
}

func normalizedResetEmail(input string) (string, bool) {
	email := strings.ToLower(strings.TrimSpace(input))
	if len(email) > 254 || strings.ContainsAny(email, "\r\n") {
		return "", false
	}
	parsed, err := mail.ParseAddress(email)
	return email, err == nil && parsed.Address == email
}

func (a *api) resetMailEncryptionKey() []byte {
	base := integrationEncryptionKey(string(a.jwtSecret))
	sum := sha256.Sum256(append([]byte("tappix:password-reset-mail:v1:"), base...))
	return sum[:]
}

func (a *api) queuePasswordReset(ctx context.Context, email string) error {
	var entropy [32]byte
	if _, err := rand.Read(entropy[:]); err != nil {
		return err
	}
	token := base64.RawURLEncoding.EncodeToString(entropy[:])
	raw, err := json.Marshal(resetMailPayload{Email: email, Token: token})
	if err != nil || len(raw) > resetMailPayloadSize {
		return errors.New("invalid reset mail payload")
	}
	// Fixed-size encrypted payloads also keep Redis request sizes independent
	// of address length. No address or raw reset token appears in queue keys.
	padded := make([]byte, resetMailPayloadSize)
	copy(padded, raw)
	ciphertext, err := encryptIntegrationSecret(a.resetMailEncryptionKey(), padded)
	if err != nil {
		return err
	}
	n, err := enqueueResetMail.Run(ctx, a.redis, resetMailKeys, tokenHash(token), ciphertext, resetMailCapacity).Int()
	if err != nil {
		return err
	}
	if n != 1 {
		return errors.New("reset mail queue full")
	}
	return nil
}

func (w *passwordResetMailer) claim(ctx context.Context) (*resetMailClaim, error) {
	lease, err := randomHex(16)
	if err != nil {
		return nil, err
	}
	values, err := claimResetMail.Run(ctx, w.api.redis, resetMailKeys, lease).StringSlice()
	if err != nil {
		return nil, err
	}
	if len(values) == 0 {
		return nil, nil
	}
	if len(values) != 2 {
		return nil, errors.New("invalid reset mail claim")
	}
	return &resetMailClaim{id: values[0], payload: []byte(values[1]), lease: lease}, nil
}

func (w *passwordResetMailer) finish(ctx context.Context, claim *resetMailClaim, outcome string) error {
	n, err := finishResetMail.Run(ctx, w.api.redis, resetMailKeys, claim.id, claim.lease, outcome).Int()
	if err != nil {
		return err
	}
	if n != 1 {
		return errors.New("reset mail lease lost")
	}
	return nil
}

func (w *passwordResetMailer) deliver(ctx context.Context, claim *resetMailClaim) (string, error) {
	raw, err := decryptIntegrationSecret(w.api.resetMailEncryptionKey(), claim.payload)
	if err != nil {
		return "discard", errors.New("reset mail decryption failed")
	}
	var payload resetMailPayload
	if json.Unmarshal(bytes.TrimRight(raw, "\x00"), &payload) != nil || tokenHash(payload.Token) != claim.id {
		return "discard", errors.New("invalid reset mail payload")
	}
	if normalized, ok := normalizedResetEmail(payload.Email); !ok || normalized != payload.Email {
		return "discard", errors.New("invalid reset mail address")
	}
	var userID, passwordHash string
	var epoch int64
	err = w.api.db.QueryRow(ctx, `SELECT id,password_hash,auth_epoch FROM users WHERE lower(email)=$1 AND status='active' AND deleted_at IS NULL`, payload.Email).Scan(&userID, &passwordHash, &epoch)
	if errors.Is(err, pgx.ErrNoRows) {
		return "discard", nil
	}
	if err != nil {
		return "retry", errors.New("reset mail account lookup failed")
	}
	credential, err := json.Marshal(passwordResetCredential{UserID: userID, CredentialVersion: authCredentialVersion(passwordHash, epoch)})
	if err != nil {
		return "discard", errors.New("invalid reset credential")
	}
	// The prepared marker keeps retries bound to the original version. A
	// password change must never turn an already delivered link into a new one.
	ready, err := prepareResetMailToken.Run(ctx, w.api.redis, resetMailKeys, claim.id, claim.lease, string(credential)).Int()
	if err != nil {
		return "retry", errors.New("reset mail token storage failed")
	}
	if ready != 1 {
		return "discard", nil
	}
	link := strings.TrimRight(envValue("APP_URL", "http://localhost:8088"), "/") + "/login?reset=" + payload.Token
	if err := w.send(ctx, payload.Email, "Tappix password reset", fmt.Sprintf(passwordResetEmailBody, link)); err != nil {
		return "retry", errors.New("reset mail delivery failed")
	}
	return "sent", nil
}

func (w *passwordResetMailer) processNext(ctx context.Context) (bool, error) {
	claim, err := w.claim(ctx)
	if err != nil || claim == nil {
		return false, err
	}
	deliveryCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	outcome, deliveryErr := w.deliver(deliveryCtx, claim)
	cancel()
	finishCtx, finishCancel := context.WithTimeout(ctx, 2*time.Second)
	defer finishCancel()
	if err := w.finish(finishCtx, claim, outcome); err != nil {
		return true, err
	}
	return true, deliveryErr
}

// StartPasswordResetWorker blocks until cancellation; main starts exactly one
// loop per API process. There is no goroutine or SMTP work on the request path.
func StartPasswordResetWorker(ctx context.Context, db *pgxpool.Pool, cache *redis.Client, secret string) {
	w := &passwordResetMailer{api: &api{db: db, redis: cache, jwtSecret: []byte(secret)}, send: sendEmailWithTimeout}
	for ctx.Err() == nil {
		processed, err := w.processNext(ctx)
		if err != nil && ctx.Err() == nil {
			// Backend/SMTP errors can contain addresses and provider responses.
			// Log only this fixed event; never payloads, IDs, or raw errors.
			slog.Warn("password reset worker attempt failed")
		}
		if processed && err == nil {
			continue
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
