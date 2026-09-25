package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var telegramAPIBase = "https://api.telegram.org"

var telegramBotName = regexp.MustCompile(`^[A-Za-z0-9_]{5,32}$`)
var telegramUUID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

type telegramUpdate struct {
	UpdateID int64 `json:"update_id"`
	Message  *struct {
		Chat struct {
			ID   int64  `json:"id"`
			Type string `json:"type"`
		} `json:"chat"`
		From struct {
			ID int64 `json:"id"`
		} `json:"from"`
		Text    string `json:"text"`
		Contact *struct {
			PhoneNumber string `json:"phone_number"`
			UserID      int64  `json:"user_id"`
		} `json:"contact"`
	} `json:"message"`
	CallbackQuery *struct {
		ID   string `json:"id"`
		From struct {
			ID int64 `json:"id"`
		} `json:"from"`
		Data string `json:"data"`
	} `json:"callback_query"`
}

func telegramConfigured() bool {
	return os.Getenv("TELEGRAM_BOT_TOKEN") != "" && telegramBotName.MatchString(strings.TrimPrefix(os.Getenv("TELEGRAM_BOT_USERNAME"), "@")) && (os.Getenv("TELEGRAM_DELIVERY_MODE") == "polling" || os.Getenv("TELEGRAM_WEBHOOK_SECRET") != "")
}

func telegramPhone(phone string) string {
	var digits strings.Builder
	for _, r := range phone {
		if r >= '0' && r <= '9' {
			digits.WriteRune(r)
		}
	}
	value := digits.String()
	if len(value) == 11 && value[0] == '8' {
		return "7" + value[1:]
	}
	return value
}

func newTelegramLinkToken() (string, string, error) {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	token := "link_" + base64.RawURLEncoding.EncodeToString(raw)
	digest := sha256.Sum256([]byte(token))
	return token, hex.EncodeToString(digest[:]), nil
}

func (a *api) customerTelegramStatus(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	var linked bool
	var subscribed bool
	err := a.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2),
		EXISTS(SELECT 1 FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2 AND consent_at IS NOT NULL)`, claims.CompanyID, claims.Subject).Scan(&linked, &subscribed)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось проверить Telegram")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"configured": telegramConfigured(), "linked": linked, "subscribed": subscribed}})
}

func (a *api) customerTelegramLink(w http.ResponseWriter, r *http.Request) {
	if !telegramConfigured() {
		fail(w, 503, "TELEGRAM_UNAVAILABLE", "Telegram пока не настроен")
		return
	}
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	var exists bool
	if err := a.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM customers WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL)`, claims.CompanyID, claims.Subject).Scan(&exists); err != nil || !exists {
		fail(w, 404, "CUSTOMER_NOT_FOUND", "Карта не найдена")
		return
	}
	token, hash, err := newTelegramLinkToken()
	if err == nil {
		_, err = a.db.Exec(r.Context(), `INSERT INTO telegram_link_requests(token_hash,company_id,customer_id,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')`, hash, claims.CompanyID, claims.Subject)
	}
	if err != nil {
		fail(w, 500, "TELEGRAM_LINK_FAILED", "Не удалось создать ссылку")
		return
	}
	username := strings.TrimPrefix(os.Getenv("TELEGRAM_BOT_USERNAME"), "@")
	write(w, 200, envelope{Success: true, Data: map[string]string{"url": "https://t.me/" + username + "?start=" + token}})
}

func (a *api) customerTelegramUnlink(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	_, err := a.db.Exec(r.Context(), `DELETE FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2`, claims.CompanyID, claims.Subject)
	if err == nil {
		_, err = a.db.Exec(r.Context(), `DELETE FROM telegram_link_requests WHERE company_id=$1 AND customer_id=$2`, claims.CompanyID, claims.Subject)
	}
	if err != nil {
		fail(w, 500, "TELEGRAM_UNLINK_FAILED", "Не удалось отключить Telegram")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"linked": false}})
}

func (a *api) telegramWebhook(w http.ResponseWriter, r *http.Request) {
	secret := os.Getenv("TELEGRAM_WEBHOOK_SECRET")
	provided := r.Header.Get("X-Telegram-Bot-Api-Secret-Token")
	if !telegramConfigured() || secret == "" || len(secret) != len(provided) || subtle.ConstantTimeCompare([]byte(secret), []byte(provided)) != 1 {
		fail(w, 403, "FORBIDDEN", "Недоступно")
		return
	}
	var update telegramUpdate
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := json.NewDecoder(r.Body).Decode(&update); err != nil {
		fail(w, 400, "INVALID_UPDATE", "Некорректное событие Telegram")
		return
	}
	if err := a.processTelegramUpdate(r.Context(), update); err != nil {
		fail(w, 500, "TELEGRAM_UPDATE_FAILED", "Не удалось обработать событие")
		return
	}
	write(w, 200, envelope{Success: true})
}

func (a *api) processTelegramUpdate(ctx context.Context, update telegramUpdate) error {
	var err error
	if update.Message != nil && update.Message.Chat.Type == "private" && update.Message.From.ID > 0 {
		message := update.Message
		switch {
		case strings.HasPrefix(message.Text, "/start link_"):
			err = a.telegramStartLink(ctx, message.From.ID, message.Chat.ID, strings.TrimSpace(strings.TrimPrefix(message.Text, "/start ")))
		case message.Contact != nil:
			err = a.telegramAcceptContact(ctx, message.From.ID, message.Chat.ID, message.Contact.UserID, message.Contact.PhoneNumber)
		case strings.HasPrefix(message.Text, "/stop"):
			_, err = a.db.Exec(ctx, `UPDATE telegram_customer_links SET consent_at=NULL,consent_nonce=left(replace(gen_random_uuid()::text, '-', ''), 16) WHERE telegram_user_id=$1`, message.From.ID)
			if err == nil {
				err = telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), message.Chat.ID, "Рассылки всех ваших карт отключены. Чтобы включить их снова, отключите Telegram в карте Tappix и подключите заново.", nil)
			}
		case strings.HasPrefix(message.Text, "/card") || strings.HasPrefix(message.Text, "/start"):
			err = a.telegramShowCards(ctx, message.From.ID, message.Chat.ID)
		default:
			err = telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), message.Chat.ID, "Команды: /card — мои карты, /stop — отключить рассылки.", nil)
		}
	} else if update.CallbackQuery != nil {
		callback := update.CallbackQuery
		if strings.HasPrefix(callback.Data, "subscribe:") && callback.From.ID > 0 {
			parts := strings.Split(strings.TrimPrefix(callback.Data, "subscribe:"), ":")
			if len(parts) != 2 || !telegramUUID.MatchString(parts[0]) || len(parts[1]) != 16 {
				return nil
			}
			tag, updateErr := a.db.Exec(ctx, `UPDATE telegram_customer_links SET consent_at=now() WHERE company_id=$1 AND telegram_user_id=$2 AND consent_nonce=$3 AND consent_at IS NULL`, parts[0], callback.From.ID, parts[1])
			err = updateErr
			if err == nil {
				message := "Карта не найдена"
				if tag.RowsAffected() > 0 {
					message = "Уведомления включены"
				}
				err = telegramBotCall(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), "answerCallbackQuery", map[string]any{"callback_query_id": callback.ID, "text": message})
			}
		}
	}
	return err
}

func (a *api) telegramStartLink(ctx context.Context, userID, chatID int64, token string) error {
	digest := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(digest[:])
	var companyName string
	err := a.db.QueryRow(ctx, `SELECT co.name FROM telegram_link_requests req JOIN companies co ON co.id=req.company_id WHERE req.token_hash=$1 AND req.consumed_at IS NULL AND req.expires_at>now()`, hash).Scan(&companyName)
	if errors.Is(err, pgx.ErrNoRows) {
		return telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, "Ссылка устарела. Откройте карту и нажмите «Подключить Telegram» ещё раз.", nil)
	}
	if err != nil {
		return err
	}
	_, err = a.db.Exec(ctx, `INSERT INTO telegram_pending_links(telegram_user_id,chat_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes') ON CONFLICT(telegram_user_id) DO UPDATE SET chat_id=excluded.chat_id,token_hash=excluded.token_hash,expires_at=excluded.expires_at`, userID, chatID, hash)
	if err != nil {
		return err
	}
	keyboard := map[string]any{"keyboard": [][]map[string]any{{{"text": "Поделиться моим номером", "request_contact": true}}}, "resize_keyboard": true, "one_time_keyboard": true}
	return telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, "Чтобы привязать карту «"+companyName+"», поделитесь своим номером. Он должен совпадать с номером карты. Рассылки включаются отдельно после привязки.", keyboard)
}

func (a *api) telegramAcceptContact(ctx context.Context, userID, chatID, contactUserID int64, phone string) error {
	if contactUserID != userID || contactUserID == 0 {
		return telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, "Нажмите кнопку «Поделиться моим номером». Чужой контакт не подходит.", nil)
	}
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var companyID, customerID, cardPhone, companyName, hash string
	err = tx.QueryRow(ctx, `SELECT req.company_id,req.customer_id,c.phone,co.name,pending.token_hash FROM telegram_pending_links pending JOIN telegram_link_requests req ON req.token_hash=pending.token_hash JOIN customers c ON c.id=req.customer_id AND c.company_id=req.company_id AND c.deleted_at IS NULL JOIN companies co ON co.id=req.company_id WHERE pending.telegram_user_id=$1 AND pending.chat_id=$2 AND pending.expires_at>now() AND req.expires_at>now() AND req.consumed_at IS NULL FOR UPDATE OF pending,req`, userID, chatID).Scan(&companyID, &customerID, &cardPhone, &companyName, &hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, "Ссылка устарела. Откройте карту и начните подключение снова.", nil)
	}
	if err != nil {
		return err
	}
	if telegramPhone(phone) != telegramPhone(cardPhone) || len(telegramPhone(phone)) < 10 {
		return telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, "Номер Telegram не совпадает с номером карты. Проверьте номер в карте или обратитесь в бизнес.", nil)
	}
	_, err = tx.Exec(ctx, `INSERT INTO telegram_customer_links(company_id,customer_id,telegram_user_id,chat_id) VALUES($1,$2,$3,$4) ON CONFLICT(company_id,customer_id) DO UPDATE SET telegram_user_id=excluded.telegram_user_id,chat_id=excluded.chat_id,consent_at=NULL,consent_nonce=left(replace(gen_random_uuid()::text, '-', ''), 16),linked_at=now()`, companyID, customerID, userID, chatID)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE telegram_link_requests SET consumed_at=now() WHERE token_hash=$1`, hash)
	if err == nil {
		_, err = tx.Exec(ctx, `DELETE FROM telegram_pending_links WHERE telegram_user_id=$1 AND token_hash=$2`, userID, hash)
	}
	if err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	var nonce string
	if err = a.db.QueryRow(ctx, `SELECT consent_nonce FROM telegram_customer_links WHERE company_id=$1 AND customer_id=$2`, companyID, customerID).Scan(&nonce); err != nil {
		return err
	}
	keyboard := map[string]any{"inline_keyboard": [][]map[string]string{{{"text": "Согласен получать предложения от " + companyName, "callback_data": "subscribe:" + companyID + ":" + nonce}}}}
	return telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, "Карта «"+companyName+"» привязана. Напишите /card, чтобы увидеть её номер и бонусы. Рассылки пока выключены; включите их кнопкой ниже.", keyboard)
}

func (a *api) telegramShowCards(ctx context.Context, userID, chatID int64) error {
	rows, err := a.db.Query(ctx, `SELECT co.name,c.customer_code,c.total_points,c.total_visits,c.company_id,c.id,coalesce(cs.branding,'{}'::jsonb) FROM telegram_customer_links link JOIN customers c ON c.id=link.customer_id AND c.company_id=link.company_id AND c.deleted_at IS NULL JOIN companies co ON co.id=link.company_id AND co.status='active' LEFT JOIN company_settings cs ON cs.company_id=c.company_id WHERE link.telegram_user_id=$1 AND link.chat_id=$2 ORDER BY link.linked_at DESC LIMIT 10`, userID, chatID)
	if err != nil {
		return err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var name, code, company, customer string
		var points, visits int
		var brandingRaw []byte
		if err := rows.Scan(&name, &code, &points, &visits, &company, &customer, &brandingRaw); err != nil {
			return err
		}
		branding := map[string]any{}
		if err := json.Unmarshal(brandingRaw, &branding); err != nil {
			return err
		}
		portal := branding
		if configured, ok := branding["guestPortal"].(map[string]any); ok {
			portal = configured
		}
		state := canonicalLoyaltyState(portal, points, visits, 0)
		text := fmt.Sprintf("%s\nКод карты: %s\nБонусы: %d", name, code, points)
		if state["mode"] == "stamps" {
			text += fmt.Sprintf("\nПосещения: %v из %v\nНаграда: %v", state["progress"], state["target"], state["rewardTitle"])
		}
		if state["mode"] == "discount" {
			text += fmt.Sprintf("\nСкидка: %v%%", state["discountPercent"])
		}
		var keyboard any
		if telegramWalletPublicURL(envOr("APP_URL", "http://localhost:8088")) {
			url, err := a.telegramWalletURL(ctx, company, customer, userID)
			if err != nil {
				return err
			}
			keyboard = map[string]any{"inline_keyboard": [][]map[string]string{{{"text": "Открыть карту (2 минуты)", "url": url}}}}
		} else {
			text += "\nПокажите QR сотруднику. Открытие сайта из бота появится после подключения публичного адреса Tappix."
		}
		if err = telegramSendCard(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, code, text, keyboard); err != nil {
			return err
		}
		count++
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if count == 0 {
		return telegramSendMessage(ctx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, "Карт пока нет. Откройте карту в Tappix и нажмите «Подключить Telegram».", nil)
	}
	return nil
}

func telegramSendMessage(ctx context.Context, base, token string, chatID int64, message string, keyboard any) error {
	if token == "" {
		return errors.New("telegram bot not configured")
	}
	body := map[string]any{"chat_id": chatID, "text": message}
	if keyboard != nil {
		body["reply_markup"] = keyboard
	}
	return telegramBotCall(ctx, base, token, "sendMessage", body)
}

func telegramBotCall(ctx context.Context, base, token, method string, body any) error {
	encoded, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(base, "/")+"/bot"+token+"/"+method, bytes.NewReader(encoded))
	if err != nil {
		return errors.New("telegram request could not be created")
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 8 * time.Second}
	response, err := client.Do(req)
	if err != nil {
		return errors.New("telegram request failed")
	}
	defer response.Body.Close()
	var result struct {
		OK         bool `json:"ok"`
		ErrorCode  int  `json:"error_code"`
		Parameters struct {
			RetryAfter int `json:"retry_after"`
		} `json:"parameters"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&result); err != nil {
		return err
	}
	if !result.OK || response.StatusCode >= 300 {
		if result.ErrorCode == 429 && result.Parameters.RetryAfter > 0 {
			return fmt.Errorf("telegram rate limited for %d seconds", result.Parameters.RetryAfter)
		}
		return fmt.Errorf("telegram API returned status %d", response.StatusCode)
	}
	return nil
}
