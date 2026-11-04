package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type telegramWalletSession struct {
	CompanyID    string             `json:"companyId"`
	CustomerID   string             `json:"customerId"`
	UserID       int64              `json:"userId"`
	LoginVersion *guestLoginVersion `json:"loginVersion,omitempty"`
}

func telegramWalletPublicURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || !strings.Contains(host, ".") {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		return !ip.IsLoopback() && !ip.IsPrivate() && !ip.IsUnspecified()
	}
	return host != ""
}

func (a *api) telegramWalletURL(ctx context.Context, company, customer string, user int64) (string, error) {
	if a.redis == nil {
		return "", errors.New("telegram wallet session storage unavailable")
	}
	var linkedAt time.Time
	var epoch int64
	err := a.db.QueryRow(ctx, `SELECT l.linked_at,co.auth_epoch FROM telegram_customer_links l JOIN customers c ON c.id=l.customer_id AND c.company_id=l.company_id JOIN companies co ON co.id=l.company_id WHERE l.company_id=$1 AND l.customer_id=$2 AND l.telegram_user_id=$3 AND c.deleted_at IS NULL AND co.status='active' AND co.deleted_at IS NULL`, company, customer, user).Scan(&linkedAt, &epoch)
	if err != nil {
		return "", err
	}
	version := &guestLoginVersion{BindingVersion: guestBindingVersion(&guestWalletProof{"telegram", strconv.FormatInt(user, 10)}, linkedAt), CompanyEpoch: epoch}
	token, hash, err := newTelegramLinkToken()
	if err != nil {
		return "", err
	}
	record, err := json.Marshal(telegramWalletSession{CompanyID: company, CustomerID: customer, UserID: user, LoginVersion: version})
	if err != nil {
		return "", err
	}
	if err = a.redis.Set(ctx, "telegram-wallet:"+hash, record, 2*time.Minute).Err(); err != nil {
		return "", err
	}
	// Fragments are not sent in HTTP requests or access logs.
	return strings.TrimRight(envOr("APP_URL", "http://localhost:8088"), "/") + "/customer/open#" + token, nil
}

func (a *api) telegramWalletExchange(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var input struct {
		Token string `json:"token"`
	}
	if !decode(w, r, &input) {
		return
	}
	if len(input.Token) != 37 || !strings.HasPrefix(input.Token, "link_") {
		fail(w, 401, "INVALID_LINK", "Ссылка недействительна. Запросите карту в боте заново")
		return
	}
	raw, err := a.redis.GetDel(r.Context(), "telegram-wallet:"+otpHash(input.Token)).Bytes()
	var record telegramWalletSession
	if err != nil || json.Unmarshal(raw, &record) != nil {
		fail(w, 401, "INVALID_LINK", "Ссылка истекла или уже использована. Запросите карту в боте заново")
		return
	}
	proof := &guestWalletProof{"telegram", strconv.FormatInt(record.UserID, 10)}
	access, refresh, err := a.issueGuestLoginTokens(r, record.CustomerID, record.CompanyID, proof, record.LoginVersion)
	if invalidAuthIdentity(err) {
		fail(w, 401, "INVALID_LINK", "Привязка карты больше не действует")
		return
	}
	if err != nil {
		fail(w, 503, "LOGIN_UNAVAILABLE", "Не удалось открыть карту. Запросите новую ссылку")
		return
	}
	a.setSessionCookies(w, access, refresh, "customer")
	write(w, 200, envelope{Success: true, Data: map[string]bool{"authenticated": true}})
}
