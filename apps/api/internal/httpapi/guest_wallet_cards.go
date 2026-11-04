package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Proof is written only by a successful channel login, never from client input.
// A wallet stays anchored to that channel; linked cards cannot bridge identities.
type guestWalletProof struct {
	Provider string `json:"provider"`
	Value    string `json:"value"`
}

// Pending login credentials pin the binding and company state at issuance.
// Email confirmation establishes a binding; it is not a login credential.
type guestLoginVersion struct {
	BindingVersion string `json:"bindingVersion"`
	CompanyEpoch   int64  `json:"companyEpoch"`
}

func (a *api) issueGuestLoginTokens(r *http.Request, customer, company string, proof *guestWalletProof, version *guestLoginVersion) (string, string, error) {
	if proof == nil || version == nil || version.BindingVersion == "" {
		return "", "", errInvalidSession
	}
	r = withGuestWalletProof(r, proof.Provider, proof.Value)
	r = r.WithContext(context.WithValue(r.Context(), authKey("guestLoginVersion"), version))
	return a.issueTokens(r, customer, company, "customer")
}

var guestCardID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func withGuestWalletProof(r *http.Request, provider, value string) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), authKey("guestWalletProof"), &guestWalletProof{provider, value}))
}

func (a *api) guestProofValid(ctx context.Context, company, customer string, proof *guestWalletProof) (bool, error) {
	if proof == nil || proof.Value == "" {
		return false, nil
	}
	var valid bool
	var err error
	switch proof.Provider {
	case "email":
		err = a.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM customer_verified_emails WHERE company_id=$1 AND customer_id=$2 AND email=$3)`, company, customer, proof.Value).Scan(&valid)
	case "telegram":
		id, e := strconv.ParseInt(proof.Value, 10, 64)
		if e != nil || id <= 0 {
			return false, nil
		}
		err = a.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2 AND telegram_user_id=$3)`, company, customer, id).Scan(&valid)
	}
	return valid, err
}

func guestBindingVersion(proof *guestWalletProof, linkedAt time.Time) string {
	return tokenHash(proof.Provider + ":" + proof.Value + ":" + linkedAt.UTC().Format(time.RFC3339Nano))
}

func (a *api) captureGuestBindings(ctx context.Context, proof *guestWalletProof) (map[string]string, error) {
	query := `SELECT cu.id,`
	switch proof.Provider {
	case "email":
		query += `link.verified_at FROM customer_verified_emails link`
	case "telegram":
		query += `link.linked_at FROM telegram_customer_links link`
	default:
		return nil, errInvalidSession
	}
	query += ` JOIN customers cu ON cu.id=link.customer_id AND cu.company_id=link.company_id
 JOIN companies co ON co.id=cu.company_id
 WHERE cu.deleted_at IS NULL AND co.status='active' AND co.deleted_at IS NULL AND `
	if proof.Provider == "email" {
		query += `link.email=$1`
	} else {
		query += `link.telegram_user_id::text=$1`
	}
	rows, err := a.db.Query(ctx, query, proof.Value)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	bindings := make(map[string]string)
	for rows.Next() {
		var id string
		var linkedAt time.Time
		if err := rows.Scan(&id, &linkedAt); err != nil {
			return nil, err
		}
		bindings[id] = guestBindingVersion(proof, linkedAt)
	}
	return bindings, rows.Err()
}

func (a *api) guestSessionBindings(ctx context.Context, claims tokenClaims) (map[string]string, error) {
	raw, err := a.redis.Get(ctx, "authsession:"+claims.SessionID).Bytes()
	if err != nil {
		return nil, err
	}
	var record authSessionRecord
	if json.Unmarshal(raw, &record) != nil || record.SessionID != claims.SessionID ||
		record.Role != "customer" || record.WalletProof == nil || claims.WalletProof == nil ||
		*record.WalletProof != *claims.WalletProof || !record.validWalletBindings() {
		return nil, errInvalidSession
	}
	return record.WalletBindings, nil
}

func (a *api) guestBindingMatches(ctx context.Context, company, customer string, proof *guestWalletProof, bindings map[string]string) (bool, error) {
	expected := bindings[customer]
	if expected == "" || proof == nil {
		return false, nil
	}
	var linkedAt time.Time
	var err error
	switch proof.Provider {
	case "email":
		err = a.db.QueryRow(ctx, `SELECT verified_at FROM customer_verified_emails WHERE company_id=$1 AND customer_id=$2 AND email=$3`, company, customer, proof.Value).Scan(&linkedAt)
	case "telegram":
		err = a.db.QueryRow(ctx, `SELECT linked_at FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2 AND telegram_user_id::text=$3`, company, customer, proof.Value).Scan(&linkedAt)
	default:
		return false, nil
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return guestBindingVersion(proof, linkedAt) == expected, nil
}

func (a *api) selectGuestCard(w http.ResponseWriter, r *http.Request, claims *tokenClaims) bool {
	target := strings.ToLower(r.Header.Get("X-Tappix-Card"))
	if target == "" || target == claims.Subject {
		return true
	}
	if claims.Role != "customer" || !guestCardID.MatchString(target) {
		fail(w, 403, "CARD_FORBIDDEN", "Карта недоступна")
		return false
	}
	valid, err := a.guestProofValid(r.Context(), claims.CompanyID, claims.Subject, claims.WalletProof)
	if err != nil {
		authUnavailable(w)
		return false
	}
	if !valid {
		fail(w, 403, "WALLET_VERIFICATION_REQUIRED", "Войдите через подтверждённый Telegram или email")
		return false
	}
	var company string
	var epoch int64
	err = a.db.QueryRow(r.Context(), `SELECT c.company_id,co.auth_epoch FROM customers c JOIN companies co ON co.id=c.company_id WHERE c.id=$1 AND c.deleted_at IS NULL AND co.status='active' AND co.deleted_at IS NULL`, target).Scan(&company, &epoch)
	if err != nil {
		fail(w, 403, "CARD_FORBIDDEN", "Карта недоступна")
		return false
	}
	if expected, ok := claims.CompanyEpochs[company]; !ok || expected != epoch {
		fail(w, 403, "CARD_FORBIDDEN", "Карта недоступна. Войдите заново")
		return false
	}
	bindings, err := a.guestSessionBindings(r.Context(), *claims)
	if err != nil {
		authUnavailable(w)
		return false
	}
	valid, err = a.guestBindingMatches(r.Context(), company, target, claims.WalletProof, bindings)
	if err != nil {
		authUnavailable(w)
		return false
	}
	if !valid {
		fail(w, 403, "CARD_FORBIDDEN", "Карта недоступна")
		return false
	}
	claims.Subject, claims.CompanyID = target, company
	return true
}

func (a *api) customerCards(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	claims := identity(r)
	verified, err := a.guestProofValid(r.Context(), claims.CompanyID, claims.Subject, claims.WalletProof)
	if err != nil {
		authUnavailable(w)
		return
	}
	provider, value := "", ""
	var bindings map[string]string
	if verified {
		provider, value = claims.WalletProof.Provider, claims.WalletProof.Value
		bindings, err = a.guestSessionBindings(r.Context(), claims)
		if err != nil {
			authUnavailable(w)
			return
		}
	}
	epochs, _ := json.Marshal(claims.CompanyEpochs)
	rows, err := a.db.Query(r.Context(), `SELECT c.id,co.name,co.slug,c.total_points,c.total_visits,
 CASE WHEN $3='email' THEN e.verified_at WHEN $3='telegram' THEN t.linked_at END
 FROM customers c JOIN companies co ON co.id=c.company_id
 LEFT JOIN customer_verified_emails e ON $3='email' AND e.company_id=c.company_id AND e.customer_id=c.id AND e.email=$4
 LEFT JOIN telegram_customer_links t ON $3='telegram' AND t.company_id=c.company_id AND t.customer_id=c.id AND t.telegram_user_id::text=$4
 WHERE c.deleted_at IS NULL AND co.status='active' AND co.deleted_at IS NULL AND co.auth_epoch=($5::jsonb->>co.id::text)::bigint AND (
 (c.id=$1 AND c.company_id=$2)
 OR e.customer_id IS NOT NULL OR t.customer_id IS NOT NULL)
 ORDER BY co.name,c.id`, claims.Subject, claims.CompanyID, provider, value, epochs)
	if err != nil {
		fail(w, 503, "WALLET_UNAVAILABLE", "Не удалось загрузить карты")
		return
	}
	defer rows.Close()
	cards := []map[string]any{}
	for rows.Next() {
		var id, name, slug string
		var points, visits int
		var linkedAt *time.Time
		if err = rows.Scan(&id, &name, &slug, &points, &visits, &linkedAt); err != nil {
			fail(w, 503, "WALLET_UNAVAILABLE", "Не удалось загрузить карты")
			return
		}
		if verified && (linkedAt == nil || bindings[id] != guestBindingVersion(claims.WalletProof, *linkedAt)) {
			continue
		}
		cards = append(cards, map[string]any{"id": id, "company": name, "slug": slug, "points": points, "visits": visits})
	}
	if rows.Err() != nil {
		fail(w, 503, "WALLET_UNAVAILABLE", "Не удалось загрузить карты")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"cards": cards, "verified": verified}})
}
