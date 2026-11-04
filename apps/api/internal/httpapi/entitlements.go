package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type entitlementSnapshot struct {
	Enabled        bool
	Limit          *int
	Used           int
	Source         string
	OverrideEndsAt *time.Time
	Writable       bool
}

type entitlementQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func subscriptionAllowsMutations(ctx context.Context, db entitlementQuerier, company string) bool {
	var allowed bool
	err := db.QueryRow(ctx, `SELECT coalesce((
		SELECT status IN('trial','active','past_due')
		AND (status='past_due' OR current_period_ends_at IS NULL OR current_period_ends_at>now())
		FROM subscriptions WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1
	),false)`, company).Scan(&allowed)
	return err == nil && allowed
}

// NULL override fields inherit the catalog; a NULL effective limit is unlimited.
// Read the latest subscription even when expired, never an older active record.
const effectiveEntitlementSQL = `SELECT coalesce(o.enabled,e.enabled,false),coalesce(o.limit_value,e.limit_value),
 CASE WHEN o.id IS NULL THEN 'plan' ELSE 'override' END,o.valid_until,
 s.status IN('trial','active','past_due') AND (s.status='past_due' OR s.current_period_ends_at IS NULL OR s.current_period_ends_at>now())
 FROM (SELECT * FROM subscriptions WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1) s
 LEFT JOIN plan_entitlements e ON e.plan_code=CASE lower(s.plan_code) WHEN 'start' THEN 'starter' WHEN 'business' THEN 'pro' WHEN 'enterprise' THEN 'pro' ELSE lower(s.plan_code) END AND e.code=$2
 LEFT JOIN LATERAL (SELECT id,enabled,limit_value,valid_until FROM subscription_overrides
 WHERE company_id=s.company_id AND entitlement_code=$2 AND (valid_until IS NULL OR valid_until>now())
 ORDER BY created_at DESC,id DESC LIMIT 1) o ON true`

func entitlementUsageSQL(code string) string {
	switch code {
	case "customers":
		return `SELECT count(*) FROM customers WHERE company_id=$1 AND deleted_at IS NULL`
	case "staff":
		return `SELECT count(*) FROM users WHERE company_id=$1 AND role='employee' AND deleted_at IS NULL`
	case "smart_links":
		return `SELECT count(*) FROM devices WHERE company_id=$1`
	case "messages_monthly":
		return `SELECT count(*) FROM notifications WHERE company_id=$1 AND created_at>=date_trunc('month',now())`
	case "branches":
		return `SELECT count(*) FROM branches WHERE company_id=$1 AND deleted_at IS NULL`
	case "integrations":
		return `SELECT count(*) FROM integration_connections WHERE company_id=$1 AND deleted_at IS NULL AND status<>'disabled'`
	}
	return ""
}

func readEntitlement(ctx context.Context, db entitlementQuerier, company, code string) (entitlementSnapshot, error) {
	result := entitlementSnapshot{Source: "plan"}
	err := db.QueryRow(ctx, effectiveEntitlementSQL, company, code).Scan(&result.Enabled, &result.Limit, &result.Source, &result.OverrideEndsAt, &result.Writable)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return entitlementSnapshot{}, err
	}
	if query := entitlementUsageSQL(code); query != "" {
		if err := db.QueryRow(ctx, query, company).Scan(&result.Used); err != nil {
			return entitlementSnapshot{}, err
		}
	}
	return result, nil
}

func limitMessage(noun string, limit entitlementSnapshot) string {
	if limit.Limit == nil {
		return "Функция недоступна на текущем тарифе"
	}
	return fmt.Sprintf("Лимит %s на текущем тарифе: %d из %d", noun, limit.Used, *limit.Limit)
}

func (a *api) entitlement(ctx context.Context, company, code string) entitlementSnapshot {
	result, err := readEntitlement(ctx, a.db, company, code)
	if err != nil {
		return entitlementSnapshot{}
	}
	result.Enabled = result.Enabled && result.Writable
	return result
}

func (a *api) checkLimit(ctx context.Context, company, code string) (bool, entitlementSnapshot) {
	s := a.entitlement(ctx, company, code)
	return s.Enabled && (s.Limit == nil || s.Used < *s.Limit), s
}

func (a *api) requireWritableSubscription(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet || r.Method == http.MethodOptions || strings.HasPrefix(r.URL.Path, "/api/v1/workspaces") {
			next.ServeHTTP(w, r)
			return
		}
		claims, _ := r.Context().Value(identityKey).(tokenClaims)
		if claims.Role == "super_admin" || claims.CompanyID == "" {
			next.ServeHTTP(w, r)
			return
		}
		if !subscriptionAllowsMutations(r.Context(), a.db, claims.CompanyID) {
			fail(w, 402, "SUBSCRIPTION_EXPIRED", "Подписка завершена. Данные доступны только для просмотра")
			return
		}
		next.ServeHTTP(w, r)
	})
}
