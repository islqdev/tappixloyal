package httpapi

import (
	"encoding/json"
	"net/http"

	"golang.org/x/crypto/bcrypt"
)

type forgotPasswordInput struct {
	Email string `json:"email"`
}

const passwordResetEmailBody = "Ссылка для смены пароля действует не более 30 минут:\n%s"

type resetPasswordInput struct {
	Token       string `json:"token"`
	NewPassword string `json:"newPassword"`
}

func (a *api) forgotPassword(w http.ResponseWriter, r *http.Request) {
	var in forgotPasswordInput
	if !decode(w, r, &in) {
		return
	}
	email, valid := normalizedResetEmail(in.Email)
	if !valid {
		fail(w, 422, "VALIDATION_ERROR", "Укажите корректный email")
		return
	}
	if err := a.queuePasswordReset(r.Context(), email); err != nil {
		authUnavailable(w)
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"accepted": true}})
}

func (a *api) resetPassword(w http.ResponseWriter, r *http.Request) {
	var in resetPasswordInput
	if !decode(w, r, &in) {
		return
	}
	if len(in.NewPassword) < 8 || len(in.NewPassword) > 72 {
		fail(w, 422, "WEAK_PASSWORD", "Пароль должен содержать минимум 8 символов")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 500, "PASSWORD_ERROR", "Не удалось изменить пароль")
		return
	}
	key := "password-reset:" + tokenHash(in.Token)
	userID, err := a.redis.GetDel(r.Context(), key).Result()
	if err != nil {
		if invalidAuthIdentity(err) {
			fail(w, 410, "RESET_TOKEN_EXPIRED", "Reset link expired")
		} else {
			authUnavailable(w)
		}
		return
	}
	// Once consumed, a failed reset requires a new link. Never restore the token:
	// an uncertain commit must not make a reset credential replayable.
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		authUnavailable(w)
		return
	}
	defer tx.Rollback(r.Context())
	result, err := tx.Exec(r.Context(), `UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1 AND status='active' AND deleted_at IS NULL`, userID, string(hash))
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось изменить пароль")
		return
	}
	if result.RowsAffected() != 1 {
		fail(w, 410, "RESET_TOKEN_EXPIRED", "Reset link expired")
		return
	}
	if err = a.revokeUserSessions(r, userID); err != nil {
		authUnavailable(w)
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		authUnavailable(w)
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"passwordChanged": true}})
}

func (a *api) listSessions(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	ids, err := a.redis.SMembers(r.Context(), "sessions:"+claims.Subject).Result()
	if err != nil {
		authUnavailable(w)
		return
	}
	items := []map[string]any{}
	for _, id := range ids {
		raw, err := a.redis.Get(r.Context(), "sessionmeta:"+id).Bytes()
		if err != nil {
			if !invalidAuthIdentity(err) {
				authUnavailable(w)
				return
			}
			_ = a.redis.SRem(r.Context(), "sessions:"+claims.Subject, id).Err()
			continue
		}
		var item map[string]any
		if json.Unmarshal(raw, &item) == nil {
			items = append(items, item)
		}
	}
	write(w, 200, envelope{Success: true, Data: items})
}

func (a *api) deleteSession(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	id := r.PathValue("id")
	revoked, err := a.revokeSession(r.Context(), claims.Subject, id)
	if err != nil {
		authUnavailable(w)
		return
	}
	if !revoked {
		fail(w, 404, "SESSION_NOT_FOUND", "Сессия не найдена")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"revoked": true}})
}

func (a *api) revokeUserSessions(r *http.Request, userID string) error {
	return revokeAllAuthSessions.Run(r.Context(), a.redis, []string{"sessions:" + userID}).Err()
}
