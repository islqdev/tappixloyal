package httpapi

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

func levelProgress(points int) map[string]any {
	levels := []struct {
		Name string
		Min  int
	}{{"Bronze", 0}, {"Silver", 500}, {"Gold", 1000}, {"Platinum", 2500}, {"Diamond", 5000}}
	current, next := levels[0], levels[len(levels)-1]
	for i, l := range levels {
		if points >= l.Min {
			current = l
			if i+1 < len(levels) {
				next = levels[i+1]
			} else {
				next = l
			}
		}
	}
	progress := 100
	if next.Min > current.Min {
		progress = (points - current.Min) * 100 / (next.Min - current.Min)
		if progress > 100 {
			progress = 100
		}
	}
	return map[string]any{"current": current.Name, "next": next.Name, "currentMin": current.Min, "nextMin": next.Min, "progress": progress, "remaining": max(0, next.Min-points)}
}

func (a *api) customerWallet(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	var points, visits, monthVisits, earned, spent int
	var referral, customerCode string
	var brandingRaw []byte
	var stampRuleBound, stampRewardAvailable bool
	err := a.db.QueryRow(r.Context(), `SELECT c.total_points,c.total_visits,coalesce(c.referral_code,''),c.customer_code,(SELECT count(*) FROM visits v WHERE v.company_id=c.company_id AND v.customer_id=c.id AND date_trunc('month',v.created_at)=date_trunc('month',now())),(SELECT coalesce(sum(amount),0) FROM bonus_ledger b WHERE b.company_id=c.company_id AND b.customer_id=c.id AND b.operation='credit' AND date_trunc('month',b.created_at)=date_trunc('month',now())),(SELECT coalesce(sum(amount),0) FROM bonus_ledger b WHERE b.company_id=c.company_id AND b.customer_id=c.id AND b.operation='debit' AND date_trunc('month',b.created_at)=date_trunc('month',now())),coalesce(cs.branding,'{}'::jsonb),cs.loyalty_reward_rule_id IS NOT NULL,EXISTS(SELECT 1 FROM customer_rewards cr WHERE cr.company_id=c.company_id AND cr.customer_id=c.id AND cr.rule_id=cs.loyalty_reward_rule_id AND cr.status IN('available','reserved') AND (cr.expires_at IS NULL OR cr.expires_at>now())) FROM customers c LEFT JOIN company_settings cs ON cs.company_id=c.company_id WHERE c.company_id=$1 AND c.id=$2`, claims.CompanyID, claims.Subject).Scan(&points, &visits, &referral, &customerCode, &monthVisits, &earned, &spent, &brandingRaw, &stampRuleBound, &stampRewardAvailable)
	if err != nil {
		fail(w, 404, "CUSTOMER_NOT_FOUND", "Карта не найдена")
		return
	}
	var monetaryValue float64
	var nextExpiry *time.Time
	var expiringAmount int
	_ = a.db.QueryRow(r.Context(), `SELECT coalesce(sum(CASE WHEN issued_amount>0 THEN monetary_value*remaining_amount/issued_amount ELSE 0 END),0),min(expires_at),coalesce(sum(remaining_amount) FILTER(WHERE expires_at<=now()+interval '30 days'),0)::integer FROM bonus_lots WHERE company_id=$1 AND customer_id=$2 AND status IN('pending','active') AND remaining_amount>0 AND (expires_at IS NULL OR expires_at>now())`, claims.CompanyID, claims.Subject).Scan(&monetaryValue, &nextExpiry, &expiringAmount)
	achievements := []map[string]any{{"code": "joined", "title": "Участник клуба", "description": "Цифровая карта активирована", "unlocked": true}, {"code": "first_visit", "title": "Первое посещение", "description": "Первый шаг сделан", "unlocked": visits >= 1}, {"code": "regular", "title": "Постоянный клиент", "description": "5 посещений", "unlocked": visits >= 5}, {"code": "favorite", "title": "Любимый клиент", "description": "10 посещений", "unlocked": visits >= 10}, {"code": "vip", "title": "VIP", "description": "Уровень Platinum", "unlocked": points >= 2500}, {"code": "ambassador", "title": "Амбассадор", "description": "Приглашён первый друг", "unlocked": false}}
	visitsTarget := 5
	if visits >= 5 {
		visitsTarget = 10
	}
	if visits >= 10 {
		visitsTarget = 25
	}
	var lastSpin *time.Time
	_ = a.db.QueryRow(r.Context(), `SELECT max(created_at) FROM customer_wheel_spins WHERE company_id=$1 AND customer_id=$2`, claims.CompanyID, claims.Subject).Scan(&lastSpin)
	canSpin := lastSpin == nil || lastSpin.Before(time.Now().Add(-7*24*time.Hour))
	branding := map[string]any{}
	_ = json.Unmarshal(brandingRaw, &branding)
	portal := branding
	if configured, ok := branding["guestPortal"].(map[string]any); ok {
		portal = configured
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"customerCode": customerCode, "level": levelProgress(points), "loyalty": canonicalLoyaltyState(portal, points, visits, monetaryValue, stampCycleState{Bound: stampRuleBound, RewardAvailable: stampRewardAvailable}), "monthly": map[string]int{"visits": monthVisits, "earned": earned, "spent": spent, "savings": spent * 10}, "bonusValue": monetaryValue, "bonusExpiry": map[string]any{"date": nextExpiry, "amount": expiringAmount}, "achievements": achievements, "nextReward": map[string]any{"title": fmt.Sprintf("Подарок за %d посещений", visitsTarget), "remaining": max(0, visitsTarget-visits), "target": visitsTarget}, "referralCode": referral, "referralUrl": fmt.Sprintf("%s/r/%s", envOr("APP_URL", "http://localhost:8088"), referral), "walletPassStatus": "planned", "wheel": map[string]any{"canSpin": canSpin, "lastSpin": lastSpin}}})
}

type stampCycleState struct {
	Bound           bool
	RewardAvailable bool
}

func canonicalLoyaltyState(config map[string]any, points, visits int, monetaryValue float64, cycleState ...stampCycleState) map[string]any {
	mode := stringConfig(config, "loyaltyMode", "points")
	target := max(2, intConfig(config, "stampsTarget", 6))
	state := map[string]any{"mode": mode, "eligible": false, "progress": 0, "remaining": 0, "target": target, "rewardTitle": stringConfig(config, "stampReward", "Подарок"), "balancePoints": points, "balanceValue": monetaryValue}
	switch mode {
	case "stamps":
		progress := visits % target
		eligible := visits > 0 && progress == 0
		if len(cycleState) > 0 && cycleState[0].Bound {
			eligible = cycleState[0].RewardAvailable
		}
		remaining := target - progress
		if eligible {
			progress, remaining = target, 0
		}
		state["progress"], state["remaining"], state["eligible"] = progress, remaining, eligible
		state["completedCycles"] = visits / target
	case "discount":
		start, step := max(0, intConfig(config, "discountStart", 3)), max(1, intConfig(config, "discountStep", 2))
		maximum, interval := max(start, intConfig(config, "discountMax", 15)), max(1, intConfig(config, "visitsPerStep", 3))
		discount := min(maximum, start+(visits/interval)*step)
		state["progress"], state["target"], state["remaining"], state["discountPercent"] = discount, maximum, max(0, maximum-discount), discount
	default:
		state["progress"], state["target"] = points, points
	}
	return state
}

func intConfig(values map[string]any, key string, fallback int) int {
	if value, ok := values[key].(float64); ok {
		return int(value)
	}
	return fallback
}
func stringConfig(values map[string]any, key, fallback string) string {
	if value, ok := values[key].(string); ok && value != "" {
		return value
	}
	return fallback
}

func (a *api) customerWheelSpin(w http.ResponseWriter, r *http.Request) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось запустить колесо")
		return
	}
	defer tx.Rollback(r.Context())
	// Serialize eligibility and awards for this card, including zero-point prizes.
	var balance int
	err = tx.QueryRow(r.Context(), `SELECT total_points FROM customers WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`, claims.CompanyID, claims.Subject).Scan(&balance)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "CUSTOMER_NOT_FOUND", "Карта не найдена")
		return
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось запустить колесо")
		return
	}
	var recent bool
	if err = tx.QueryRow(r.Context(), `SELECT exists(SELECT 1 FROM customer_wheel_spins WHERE company_id=$1 AND customer_id=$2 AND created_at>now()-interval '7 days')`, claims.CompanyID, claims.Subject).Scan(&recent); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось проверить доступность колеса")
		return
	}
	if recent {
		fail(w, 409, "SPIN_NOT_AVAILABLE", "Следующая попытка будет доступна через неделю")
		return
	}
	buf := []byte{0}
	if _, err = rand.Read(buf); err != nil {
		fail(w, 500, "SPIN_FAILED", "Не удалось запустить колесо")
		return
	}
	prizes := []struct {
		Value int
		Label string
	}{{20, "20 бонусов"}, {20, "20 бонусов"}, {50, "50 бонусов"}, {0, "Двойные бонусы"}, {0, "Подарок от компании"}}
	prize := prizes[int(buf[0])%len(prizes)]
	if prize.Value > 0 {
		err = tx.QueryRow(r.Context(), `UPDATE customers SET total_points=total_points+$3,updated_at=now() WHERE company_id=$1 AND id=$2 RETURNING total_points`, claims.CompanyID, claims.Subject, prize.Value).Scan(&balance)
		if err == nil {
			var ledgerID string
			err = tx.QueryRow(r.Context(), `INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description) VALUES($1,$2,'credit',$3,$4,'Приз: счастливое колесо') RETURNING id`, claims.CompanyID, claims.Subject, prize.Value, balance).Scan(&ledgerID)
			if err == nil {
				err = posintegration.IssueBonusLot(r.Context(), tx, claims.CompanyID, claims.Subject, ledgerID, "", prize.Value)
			}
		}
	}
	if err == nil {
		_, err = tx.Exec(r.Context(), `INSERT INTO customer_wheel_spins(company_id,customer_id,prize_type,prize_value,prize_label) VALUES($1,$2,$3,$4,$5)`, claims.CompanyID, claims.Subject, "reward", prize.Value, prize.Label)
	}
	if err != nil || tx.Commit(r.Context()) != nil {
		fail(w, 500, "SPIN_FAILED", "Не удалось сохранить приз")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"label": prize.Label, "points": prize.Value, "balance": balance}})
}

func (a *api) publicReferral(w http.ResponseWriter, r *http.Request) {
	var token, company, companyID, customerID, programID string
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	err := a.db.QueryRow(r.Context(), `SELECT d.token,co.name,c.company_id,c.id,p.id FROM customers c JOIN companies co ON co.id=c.company_id AND co.status='active' JOIN referral_programs p ON p.company_id=c.company_id AND p.status='active' JOIN LATERAL (SELECT token FROM devices WHERE company_id=c.company_id AND is_active AND destination='join' ORDER BY created_at LIMIT 1) d ON true WHERE c.referral_code=$1 AND c.deleted_at IS NULL`, code).Scan(&token, &company, &companyID, &customerID, &programID)
	if err != nil {
		fail(w, 404, "REFERRAL_NOT_FOUND", "Приглашение недействительно")
		return
	}
	anonymousID := truncate(strings.TrimSpace(r.URL.Query().Get("anonymousId")), 160)
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось сохранить приглашение")
		return
	}
	defer tx.Rollback(r.Context())
	var attributionID string
	if anonymousID != "" {
		err = tx.QueryRow(r.Context(), `INSERT INTO referral_attributions(company_id,program_id,referrer_customer_id,referral_code,anonymous_id,source,metadata)
			SELECT $1,$2,$3,$4,$5,'share_link',jsonb_build_object('userAgent',$6) WHERE NOT EXISTS(SELECT 1 FROM referral_attributions WHERE company_id=$1 AND program_id=$2 AND referral_code=$4 AND anonymous_id=$5) RETURNING id`, companyID, programID, customerID, code, anonymousID, truncate(r.UserAgent(), 240)).Scan(&attributionID)
		if errors.Is(err, pgx.ErrNoRows) {
			err = tx.QueryRow(r.Context(), `SELECT id FROM referral_attributions WHERE company_id=$1 AND program_id=$2 AND referral_code=$3 AND anonymous_id=$4 ORDER BY clicked_at DESC LIMIT 1`, companyID, programID, code, anonymousID).Scan(&attributionID)
		}
	} else {
		err = tx.QueryRow(r.Context(), `INSERT INTO referral_attributions(company_id,program_id,referrer_customer_id,referral_code,source,metadata) VALUES($1,$2,$3,$4,'share_link',jsonb_build_object('userAgent',$5)) RETURNING id`, companyID, programID, customerID, code, truncate(r.UserAgent(), 240)).Scan(&attributionID)
	}
	if err == nil {
		err = appendCustomerEvent(r, tx, companyID, customerID, "referral.created", "", "referral-created:"+attributionID, map[string]any{"attributionId": attributionID, "referralCode": code, "source": "share_link"})
	}
	if err != nil || tx.Commit(r.Context()) != nil {
		fail(w, 500, "REFERRAL_TRACKING_FAILED", "Не удалось сохранить приглашение")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]string{"token": token, "company": company, "referralCode": code}})
}
