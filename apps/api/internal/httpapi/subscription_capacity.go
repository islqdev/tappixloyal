package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

type capacityPeriod struct {
	From     time.Time `json:"from"`
	To       time.Time `json:"to"`
	Timezone string    `json:"timezone"`
}

type subscriptionCapacityItem struct {
	Code           string          `json:"code"`
	Enabled        bool            `json:"enabled"`
	Limit          *int            `json:"limit"`
	Used           int             `json:"used"`
	Remaining      *int            `json:"remaining"`
	State          string          `json:"state"`
	Source         string          `json:"source"`
	OverrideEndsAt *time.Time      `json:"overrideEndsAt"`
	Period         *capacityPeriod `json:"period,omitempty"`
}

func capacityFromEntitlement(code string, s entitlementSnapshot) subscriptionCapacityItem {
	item := subscriptionCapacityItem{Code: code, Enabled: s.Enabled, Limit: s.Limit, Used: s.Used, Source: s.Source, OverrideEndsAt: s.OverrideEndsAt}
	switch {
	case !s.Enabled:
		zero := 0
		item.State, item.Remaining = "disabled", &zero
	case s.Limit == nil:
		item.State = "unlimited"
	default:
		remaining := max(0, *s.Limit-s.Used)
		item.State, item.Remaining = "available", &remaining
		if remaining == 0 {
			item.State = "exhausted"
		}
	}
	return item
}

func (a *api) getSubscriptionCapacity(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	tx, err := a.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		fail(w, 500, "CAPACITY_UNAVAILABLE", "Не удалось загрузить лимиты компании")
		return
	}
	defer tx.Rollback(ctx)
	var status string
	var end *time.Time
	var asOf time.Time
	var month capacityPeriod
	err = tx.QueryRow(ctx, `SELECT coalesce(s.status::text,'expired'),s.current_period_ends_at,now(),
 date_trunc('month',now()),date_trunc('month',now())+interval '1 month',current_setting('TimeZone')
 FROM companies c LEFT JOIN LATERAL (SELECT status,current_period_ends_at FROM subscriptions
 WHERE company_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1) s ON true
 WHERE c.id=$1 AND c.deleted_at IS NULL`, companyID(r)).Scan(&status, &end, &asOf, &month.From, &month.To, &month.Timezone)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 403, "TENANT_REQUIRED", "Выберите компанию")
		return
	}
	if err != nil {
		fail(w, 500, "CAPACITY_UNAVAILABLE", "Не удалось загрузить лимиты компании")
		return
	}
	status = effectiveSubscriptionReadStatus(status, end, asOf)
	readOnly := status != "active" && status != "trial" && status != "past_due"
	items := make([]subscriptionCapacityItem, 0, 5)
	for _, code := range []string{"customers", "staff", "branches", "smart_links", "messages_monthly"} {
		snapshot, err := readEntitlement(ctx, tx, companyID(r), code)
		if err != nil {
			fail(w, 500, "CAPACITY_UNAVAILABLE", "Не удалось загрузить лимиты компании")
			return
		}
		item := capacityFromEntitlement(code, snapshot)
		if code == "messages_monthly" {
			item.Period = &month
		}
		items = append(items, item)
	}
	if err := tx.Commit(ctx); err != nil {
		fail(w, 500, "CAPACITY_UNAVAILABLE", "Не удалось загрузить лимиты компании")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"asOf": asOf, "subscriptionStatus": status, "readOnly": readOnly, "items": items}})
}
