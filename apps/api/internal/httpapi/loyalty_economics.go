package httpapi

import (
	"context"
	"fmt"
	"math"
)

// Экономика программы лояльности: кэшбэк, срок жизни баллов и потолок списания.
//
// Раньше начисление было плоским — loyalty_rules.actions->>'amount' на визит, вне
// зависимости от суммы чека, — а списание ограничивалось только балансом клиента
// и суммой чека. Настройки ниже добавляют процент от чека и потолок оплаты
// бонусами; обе величины хранятся в company_settings.branding->'guestPortal'
// рядом с остальной конфигурацией программы.
//
// Совместимость: нулевое или отсутствующее значение означает «как раньше».
// cashbackPercent = 0 оставляет плоское начисление, maxRedeemPercent = 0 — старый
// потолок в размере всего чека. Компании, которые ничего не меняли, не замечают
// этого кода.

const (
	maxCashbackPercent    = 50
	maxRedeemSharePercent = 100
	maxPointsLifetimeDays = 3650
	maxFixedDiscount      = 90
	maxMinCheckAmount     = 100_000_000
)

// validateLoyaltyEconomics проверяет денежные поля настроек. Возвращает пустую
// строку, когда всё в границах, иначе — сообщение для владельца.
func validateLoyaltyEconomics(in map[string]any, mode string) string {
	cashback := intConfig(in, "cashbackPercent", 0)
	if cashback < 0 || cashback > maxCashbackPercent {
		return fmt.Sprintf("Кэшбэк должен быть от 0 до %d %%", maxCashbackPercent)
	}
	redeem := intConfig(in, "maxRedeemPercent", 0)
	if redeem < 0 || redeem > maxRedeemSharePercent {
		return fmt.Sprintf("Оплата бонусами должна быть от 0 до %d %% чека", maxRedeemSharePercent)
	}
	lifetime := intConfig(in, "pointsLifetimeDays", 0)
	if lifetime < 0 || lifetime > maxPointsLifetimeDays {
		return fmt.Sprintf("Срок жизни баллов должен быть от 0 до %d дней", maxPointsLifetimeDays)
	}
	discount := intConfig(in, "discountValue", 0)
	if discount < 0 || discount > maxFixedDiscount {
		return fmt.Sprintf("Скидка должна быть от 0 до %d %%", maxFixedDiscount)
	}
	minCheck := intConfig(in, "discountMinCheck", 0)
	if minCheck < 0 || minCheck > maxMinCheckAmount {
		return "Минимальная сумма чека указана некорректно"
	}
	// Скидка в 0 % — это выключенная программа, а не настроенная. Владелец,
	// сохранивший такое, ушёл бы с экрана в уверенности, что скидка работает.
	if mode == "discount" && discount == 0 && intConfig(in, "discountStart", 0) == 0 {
		return "Укажите размер скидки больше нуля"
	}
	return ""
}

// loyaltyEconomics — действующая экономика компании, прочитанная из настроек.
type loyaltyEconomics struct {
	Mode             string
	CashbackPercent  int
	MaxRedeemPercent int
}

// loyaltyEconomicsFor читает экономику программы. При любой ошибке чтения
// возвращает нулевую структуру: чек не должен падать из-за настроек, а нули
// означают прежнее поведение.
func (a *api) loyaltyEconomicsFor(ctx context.Context, companyID string) loyaltyEconomics {
	var portal map[string]any
	if err := a.db.QueryRow(ctx, `SELECT coalesce(branding->'guestPortal','{}'::jsonb) FROM company_settings WHERE company_id=$1`, companyID).Scan(&portal); err != nil {
		return loyaltyEconomics{}
	}
	mode, _ := portal["loyaltyMode"].(string)
	return loyaltyEconomics{
		Mode:             mode,
		CashbackPercent:  intConfig(portal, "cashbackPercent", 0),
		MaxRedeemPercent: intConfig(portal, "maxRedeemPercent", 0),
	}
}

// EarnedFor возвращает начисление за чек. Процент от суммы применяется только в
// бонусном режиме и только когда он задан; иначе действует flat — прежнее
// значение из loyalty_rules, переданное вызывающей стороной.
func (e loyaltyEconomics) EarnedFor(netAmount float64, flat int) int {
	if e.Mode != "points" || e.CashbackPercent <= 0 || netAmount <= 0 {
		return flat
	}
	return int(math.Round(netAmount * float64(e.CashbackPercent) / 100))
}

// RedeemLimitFor возвращает максимум бонусов, которым можно оплатить чек.
// Ноль означает «потолка нет» — ограничивает только сумма чека и баланс.
func (e loyaltyEconomics) RedeemLimitFor(netAmount float64) float64 {
	if e.MaxRedeemPercent <= 0 || e.MaxRedeemPercent >= maxRedeemSharePercent {
		return netAmount
	}
	return math.Floor(netAmount * float64(e.MaxRedeemPercent) / 100)
}
