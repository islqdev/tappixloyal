package httpapi

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
)

// Proof is written only by a successful channel login, never from client input.
// A wallet stays anchored to that channel; linked cards cannot bridge identities.
type guestWalletProof struct {
	Provider string `json:"provider"`
	Value    string `json:"value"`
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

func (a *api) selectGuestCard(w http.ResponseWriter, r *http.Request, claims *tokenClaims) bool {
	target := r.Header.Get("X-Tappix-Card")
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
	err = a.db.QueryRow(r.Context(), `SELECT c.company_id FROM customers c JOIN companies co ON co.id=c.company_id WHERE c.id=$1 AND c.deleted_at IS NULL AND co.status='active' AND co.deleted_at IS NULL`, target).Scan(&company)
	if err != nil {
		fail(w, 403, "CARD_FORBIDDEN", "Карта недоступна")
		return false
	}
	valid, err = a.guestProofValid(r.Context(), company, target, claims.WalletProof)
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
	if verified {
		provider, value = claims.WalletProof.Provider, claims.WalletProof.Value
	}
	rows, err := a.db.Query(r.Context(), `SELECT c.id,co.name,co.slug,c.total_points,c.total_visits
 FROM customers c JOIN companies co ON co.id=c.company_id
 WHERE c.deleted_at IS NULL AND co.status='active' AND co.deleted_at IS NULL AND (
 (c.id=$1 AND c.company_id=$2)
 OR ($3='email' AND EXISTS(SELECT 1 FROM customer_verified_emails e WHERE e.company_id=c.company_id AND e.customer_id=c.id AND e.email=$4))
 OR ($3='telegram' AND EXISTS(SELECT 1 FROM telegram_customer_links t WHERE t.company_id=c.company_id AND t.customer_id=c.id AND t.telegram_user_id::text=$4)))
 ORDER BY co.name,c.id`, claims.Subject, claims.CompanyID, provider, value)
	if err != nil {
		fail(w, 503, "WALLET_UNAVAILABLE", "Не удалось загрузить карты")
		return
	}
	defer rows.Close()
	cards := []map[string]any{}
	for rows.Next() {
		var id, name, slug string
		var points, visits int
		if err = rows.Scan(&id, &name, &slug, &points, &visits); err != nil {
			fail(w, 503, "WALLET_UNAVAILABLE", "Не удалось загрузить карты")
			return
		}
		cards = append(cards, map[string]any{"id": id, "company": name, "slug": slug, "points": points, "visits": visits})
	}
	if rows.Err() != nil {
		fail(w, 503, "WALLET_UNAVAILABLE", "Не удалось загрузить карты")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"cards": cards, "verified": verified}})
}
