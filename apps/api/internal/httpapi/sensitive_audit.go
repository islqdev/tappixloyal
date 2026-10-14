package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

func validateSensitiveReason(w http.ResponseWriter, reason *string) bool {
	*reason = strings.TrimSpace(*reason)
	if n := utf8.RuneCountInString(*reason); n < 5 || n > 500 {
		fail(w, 422, "REASON_REQUIRED", "Reason must contain 5 to 500 characters")
		return false
	}
	return true
}

// Domain audits commit with their mutation. The HTTP middleware separately logs attempts.
func appendSensitiveAudit(r *http.Request, tx pgx.Tx, company, action, entityType, entityID, reason string, before any, after map[string]any) error {
	actor := identity(r).Subject
	if actor == "" {
		return errors.New("sensitive action requires a session actor")
	}
	beforeJSON, err := json.Marshal(before)
	if err != nil {
		return err
	}
	after["reason"] = reason
	afterJSON, err := json.Marshal(after)
	if err != nil {
		return err
	}
	_, err = tx.Exec(r.Context(), `INSERT INTO audit_logs(company_id,actor_id,action,entity_type,entity_id,request_id,before_data,after_data)
		VALUES(nullif($1,'')::uuid,$2,$3,$4,nullif($5,'')::uuid,$6,$7::jsonb,$8::jsonb)`, company, actor, action, entityType, entityID, r.Header.Get("X-Request-ID"), beforeJSON, afterJSON)
	return err
}
