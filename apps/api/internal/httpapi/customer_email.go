package httpapi

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type customerEmailInput struct {
	Email   string `json:"email"`
	Company string `json:"company"`
	Code    string `json:"code"`
}
type customerEmailCode struct {
	otpRecord
	Email string `json:"email"`
}

var customerEmailSend = sendEmailWithTimeout

func normalizedCustomerEmail(value string) (string, bool) {
	value = strings.ToLower(strings.TrimSpace(value))
	address, err := mail.ParseAddress(value)
	return value, err == nil && address.Address == value && len(value) <= 254 && !strings.ContainsAny(value, "\r\n")
}
func customerEmailKey(purpose, company, identity string) string {
	return "customer-email:" + purpose + ":" + otpHash(company+":"+identity)
}
func customerEmailDelivery() string {
	host := strings.ToLower(strings.TrimSpace(envValue("SMTP_HOST", "mailpit")))
	if host == "mailpit" || host == "mailhog" || host == "localhost" || host == "127.0.0.1" {
		return "test"
	}
	return "external"
}

func (a *api) customerEmailStatus(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	var email string
	err := a.db.QueryRow(r.Context(), `SELECT email FROM customer_verified_emails WHERE company_id=$1 AND customer_id=$2`, claims.CompanyID, claims.Subject).Scan(&email)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		fail(w, 503, "EMAIL_UNAVAILABLE", "Email временно недоступен")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	write(w, 200, envelope{Success: true, Data: map[string]any{"email": email, "verified": email != "", "delivery": customerEmailDelivery()}})
}

func (a *api) customerEmailRequest(w http.ResponseWriter, r *http.Request) {
	a.requestCustomerEmail(w, r, false)
}
func (a *api) customerEmailLoginRequest(w http.ResponseWriter, r *http.Request) {
	a.requestCustomerEmail(w, r, true)
}
func (a *api) requestCustomerEmail(w http.ResponseWriter, r *http.Request, login bool) {
	var in customerEmailInput
	if !decode(w, r, &in) {
		return
	}
	email, valid := normalizedCustomerEmail(in.Email)
	company := strings.ToLower(strings.TrimSpace(in.Company))
	if !valid || (login && company == "") {
		fail(w, 422, "VALIDATION_ERROR", "Укажите корректный email и заведение")
		return
	}
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	purpose, identity := "verify", claims.Subject
	if login {
		purpose, identity = "login", email
	} else {
		company = claims.CompanyID
	}
	key := customerEmailKey(purpose, company, identity)
	allowed, err := a.redis.SetNX(r.Context(), key+":cooldown", "1", time.Minute).Result()
	if err != nil {
		fail(w, 503, "EMAIL_UNAVAILABLE", "Email временно недоступен")
		return
	}
	if !allowed {
		fail(w, 429, "EMAIL_LIMIT", "Подождите минуту перед повторным запросом")
		return
	}
	customerID, companyID := claims.Subject, claims.CompanyID
	var loginVersion *guestLoginVersion
	if login {
		var linkedAt time.Time
		var epoch int64
		err = a.db.QueryRow(r.Context(), `SELECT c.id,c.company_id,e.verified_at,co.auth_epoch FROM customer_verified_emails e JOIN customers c ON c.id=e.customer_id AND c.company_id=e.company_id AND c.deleted_at IS NULL JOIN companies co ON co.id=c.company_id AND co.status='active' AND co.deleted_at IS NULL WHERE co.slug=$1 AND e.email=$2`, company, email).Scan(&customerID, &companyID, &linkedAt, &epoch)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			fail(w, 503, "EMAIL_UNAVAILABLE", "Email временно недоступен")
			return
		}
		if err == nil {
			loginVersion = &guestLoginVersion{BindingVersion: guestBindingVersion(&guestWalletProof{"email", email}, linkedAt), CompanyEpoch: epoch}
		}
	}
	if err == nil {
		number, e := rand.Int(rand.Reader, big.NewInt(1000000))
		if e != nil {
			fail(w, 503, "EMAIL_UNAVAILABLE", "Не удалось создать код")
			return
		}
		code := fmt.Sprintf("%06d", number.Int64())
		raw, _ := json.Marshal(customerEmailCode{otpRecord: otpRecord{CustomerID: customerID, CompanyID: companyID, CodeHash: otpHash(code), LoginVersion: loginVersion}, Email: email})
		if e = a.redis.Set(r.Context(), key, raw, 5*time.Minute).Err(); e != nil {
			fail(w, 503, "EMAIL_UNAVAILABLE", "Не удалось сохранить код")
			return
		}
		subject := "Подтверждение email карты Tappix"
		if login {
			subject = "Вход в карту Tappix"
		}
		if e = customerEmailSend(r.Context(), email, subject, "Ваш код: "+code+". Действует 5 минут. Никому его не сообщайте. Если вы не запрашивали код, проигнорируйте письмо."); e != nil {
			a.redis.Del(r.Context(), key)
			if !login {
				fail(w, 503, "EMAIL_UNAVAILABLE", "Письмо не отправлено. Попробуйте позже")
				return
			}
			// Anonymous requests must not expose whether this account exists.
		}
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"delivery": customerEmailDelivery(), "expiresIn": 300}})
}

func (a *api) customerEmailConfirm(w http.ResponseWriter, r *http.Request) {
	a.confirmCustomerEmail(w, r, false)
}
func (a *api) customerEmailLoginVerify(w http.ResponseWriter, r *http.Request) {
	a.confirmCustomerEmail(w, r, true)
}
func (a *api) confirmCustomerEmail(w http.ResponseWriter, r *http.Request, login bool) {
	var in customerEmailInput
	if !decode(w, r, &in) {
		return
	}
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	company, identity, purpose := claims.CompanyID, claims.Subject, "verify"
	if login {
		var valid bool
		identity, valid = normalizedCustomerEmail(in.Email)
		company = strings.ToLower(strings.TrimSpace(in.Company))
		purpose = "login"
		if !valid || company == "" {
			fail(w, 401, "CODE_INVALID", "Неверный или истёкший код")
			return
		}
	}
	key := customerEmailKey(purpose, company, identity)
	raw, err := consumeCustomerOTP.Run(r.Context(), a.redis, []string{key}, otpHash(strings.TrimSpace(in.Code))).Text()
	if err != nil {
		fail(w, 503, "EMAIL_UNAVAILABLE", "Проверка email временно недоступна")
		return
	}
	var record customerEmailCode
	if raw == "" || json.Unmarshal([]byte(raw), &record) != nil {
		fail(w, 401, "CODE_INVALID", "Неверный или истёкший код")
		return
	}
	if !login {
		if record.CompanyID != claims.CompanyID || record.CustomerID != claims.Subject {
			fail(w, 401, "CODE_INVALID", "Неверный код")
			return
		}
		_, err = a.db.Exec(r.Context(), `INSERT INTO customer_verified_emails(company_id,customer_id,email) VALUES($1,$2,$3) ON CONFLICT(company_id,customer_id) DO UPDATE SET email=excluded.email,verified_at=now()`, claims.CompanyID, claims.Subject, record.Email)
		if err != nil {
			fail(w, 409, "EMAIL_NOT_SAVED", "Email не подключён. Возможно, он уже используется другой картой этого заведения")
			return
		}
	} else {
		var valid bool
		err = a.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM customer_verified_emails e JOIN customers c ON c.id=e.customer_id AND c.company_id=e.company_id AND c.deleted_at IS NULL JOIN companies co ON co.id=c.company_id AND co.status='active' AND co.deleted_at IS NULL WHERE e.company_id=$1 AND e.customer_id=$2 AND e.email=$3 AND co.slug=$4)`, record.CompanyID, record.CustomerID, record.Email, company).Scan(&valid)
		if err != nil || !valid {
			fail(w, 401, "CODE_INVALID", "Email больше не привязан к этой карте")
			return
		}
		access, refresh, e := a.issueGuestLoginTokens(r, record.CustomerID, record.CompanyID, &guestWalletProof{"email", record.Email}, record.LoginVersion)
		if invalidAuthIdentity(e) {
			fail(w, 401, "CODE_INVALID", "Привязка email изменилась. Запросите новый код")
			return
		}
		if e != nil {
			fail(w, 503, "LOGIN_UNAVAILABLE", "Не удалось создать сессию")
			return
		}
		a.setSessionCookies(w, access, refresh, "customer")
	}
	w.Header().Set("Cache-Control", "no-store")
	write(w, 200, envelope{Success: true, Data: map[string]bool{"verified": true}})
}
