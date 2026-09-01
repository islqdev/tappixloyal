package httpapi

import "testing"

// Экономика управляет деньгами на кассе, поэтому проверяется здесь целиком, а не
// через ручку: границы, обратная совместимость и совпадение котировки с закрытием.

func TestLoyaltyEconomicsKeepsFlatAccrualWhenCashbackUnset(t *testing.T) {
	// Компания, которая ничего не настраивала, должна начислять ровно столько же,
	// сколько до появления процента. Это условие обратной совместимости.
	for _, economics := range []loyaltyEconomics{
		{},
		{Mode: "points"},
		{Mode: "points", CashbackPercent: 0},
		{Mode: "stamps", CashbackPercent: 10},
		{Mode: "discount", CashbackPercent: 10},
	} {
		if got := economics.EarnedFor(10000, 20); got != 20 {
			t.Fatalf("режим %q с кэшбэком %d%%: начислено %d, ожидалось плоское 20", economics.Mode, economics.CashbackPercent, got)
		}
	}
}

func TestLoyaltyEconomicsAppliesCashbackPercent(t *testing.T) {
	economics := loyaltyEconomics{Mode: "points", CashbackPercent: 5}
	for _, tc := range []struct {
		net  float64
		want int
	}{
		{net: 10000, want: 500},
		{net: 1990, want: 100}, // округление к ближайшему, а не усечение
		{net: 10, want: 1},     // 0.5 → 1
		{net: 0, want: 20},     // нулевой чек падает на плоское значение
	} {
		if got := economics.EarnedFor(tc.net, 20); got != tc.want {
			t.Fatalf("кэшбэк 5%% с чека %.0f = %d, ожидалось %d", tc.net, got, tc.want)
		}
	}
}

func TestLoyaltyEconomicsRedeemLimit(t *testing.T) {
	// Ноль и 100 означают «потолка нет»: ограничивает только сумма чека.
	for _, percent := range []int{0, 100} {
		economics := loyaltyEconomics{Mode: "points", MaxRedeemPercent: percent}
		if got := economics.RedeemLimitFor(5000); got != 5000 {
			t.Fatalf("потолок %d%%: лимит %.0f, ожидалась вся сумма чека 5000", percent, got)
		}
	}
	economics := loyaltyEconomics{Mode: "points", MaxRedeemPercent: 50}
	if got := economics.RedeemLimitFor(5000); got != 2500 {
		t.Fatalf("потолок 50%% с чека 5000 = %.0f, ожидалось 2500", got)
	}
	// Округление вниз: потолок не должен позволить списать больше правила.
	if got := economics.RedeemLimitFor(999); got != 499 {
		t.Fatalf("потолок 50%% с чека 999 = %.0f, ожидалось 499 (округление вниз)", got)
	}
}

func TestValidateLoyaltyEconomicsRejectsOutOfRange(t *testing.T) {
	for _, tc := range []struct {
		name string
		in   map[string]any
		mode string
	}{
		{name: "кэшбэк выше предела", in: map[string]any{"cashbackPercent": float64(51)}, mode: "points"},
		{name: "отрицательный кэшбэк", in: map[string]any{"cashbackPercent": float64(-1)}, mode: "points"},
		{name: "списание выше 100%", in: map[string]any{"maxRedeemPercent": float64(101)}, mode: "points"},
		{name: "срок жизни за пределом", in: map[string]any{"pointsLifetimeDays": float64(3651)}, mode: "points"},
		{name: "скидка выше предела", in: map[string]any{"discountValue": float64(91)}, mode: "discount"},
		{name: "отрицательная минимальная сумма", in: map[string]any{"discountValue": float64(5), "discountMinCheck": float64(-1)}, mode: "discount"},
		{name: "скидка не задана", in: map[string]any{}, mode: "discount"},
	} {
		if got := validateLoyaltyEconomics(tc.in, tc.mode); got == "" {
			t.Fatalf("%s: настройки приняты, ожидалась ошибка", tc.name)
		}
	}
}

func TestValidateLoyaltyEconomicsAcceptsValidSettings(t *testing.T) {
	for _, tc := range []struct {
		name string
		in   map[string]any
		mode string
	}{
		{name: "пустые настройки бонусов", in: map[string]any{}, mode: "points"},
		{name: "полные настройки бонусов", in: map[string]any{"cashbackPercent": float64(5), "pointsLifetimeDays": float64(180), "maxRedeemPercent": float64(50)}, mode: "points"},
		{name: "фиксированная скидка", in: map[string]any{"discountValue": float64(10), "discountMinCheck": float64(5000)}, mode: "discount"},
		{name: "накопительная скидка прошлого поколения", in: map[string]any{"discountStart": float64(3)}, mode: "discount"},
		{name: "штампы не требуют скидки", in: map[string]any{}, mode: "stamps"},
	} {
		if got := validateLoyaltyEconomics(tc.in, tc.mode); got != "" {
			t.Fatalf("%s: отклонены корректные настройки — %s", tc.name, got)
		}
	}
}

func TestPercentChangeHandlesEmptyBaseline(t *testing.T) {
	// Пустой предыдущий период не должен превращаться в «+100%» или «+∞%».
	if got := percentChange(500, 0); got != nil {
		t.Fatalf("рост от нулевой базы = %v, ожидался nil", *got)
	}
	if got := percentChange(0, 0); got != nil {
		t.Fatalf("рост от нуля к нулю = %v, ожидался nil", *got)
	}
	got := percentChange(118, 100)
	if got == nil || *got != 18 {
		t.Fatalf("рост со 100 до 118 = %v, ожидалось 18", got)
	}
	if drop := percentChange(80, 100); drop == nil || *drop != -20 {
		t.Fatalf("падение со 100 до 80 = %v, ожидалось -20", drop)
	}
}
