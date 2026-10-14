package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

type summaryMetric struct {
	Value    *float64 `json:"value"`
	Previous *float64 `json:"previous"`
	Scope    string   `json:"scope"`
	State    string   `json:"state"`
}
type summaryPeriod struct {
	From        time.Time `json:"from"`
	ToExclusive time.Time `json:"toExclusive"`
	Timezone    string    `json:"timezone"`
}
type summaryScope struct {
	Type     string  `json:"type"`
	BranchID *string `json:"branchId"`
}
type summaryCapabilities struct {
	BonusRewards bool `json:"bonusRewards"`
	BonusBalance bool `json:"bonusBalance"`
	Sales        bool `json:"sales"`
}
type summaryMetrics struct {
	Visits           summaryMetric `json:"visits"`
	ActiveGuests     summaryMetric `json:"activeGuests"`
	ReturningGuests  summaryMetric `json:"returningGuests"`
	ReturningShare   summaryMetric `json:"returningShare"`
	NewRegistrations summaryMetric `json:"newRegistrations"`
	BonusCredited    summaryMetric `json:"bonusCredited"`
	BonusDebited     summaryMetric `json:"bonusDebited"`
	RewardsRedeemed  summaryMetric `json:"rewardsRedeemed"`
	BonusBalance     summaryMetric `json:"bonusBalance"`
}
type summaryDay struct {
	Date         string `json:"date"`
	Visits       int64  `json:"visits"`
	FirstVisits  int64  `json:"firstVisits"`
	RepeatVisits int64  `json:"repeatVisits"`
}
type analyticsSummaryResponse struct {
	Period         summaryPeriod       `json:"period"`
	PreviousPeriod summaryPeriod       `json:"previousPeriod"`
	AsOf           time.Time           `json:"asOf"`
	Scope          summaryScope        `json:"scope"`
	Capabilities   summaryCapabilities `json:"capabilities"`
	Metrics        summaryMetrics      `json:"metrics"`
	Series         []summaryDay        `json:"series"`
}

func summaryCount(value, previous int64, scope string) summaryMetric {
	current, past := float64(value), float64(previous)
	state := "ready"
	if value == 0 {
		state = "no_data"
	}
	return summaryMetric{Value: &current, Previous: &past, Scope: scope, State: state}
}

func summaryRatio(value, total, previous, previousTotal int64, scope string) summaryMetric {
	metric := summaryMetric{Scope: scope, State: "no_data"}
	if total > 0 {
		v := float64(value) * 100 / float64(total)
		metric.Value = &v
		metric.State = "ready"
	}
	if previousTotal > 0 {
		v := float64(previous) * 100 / float64(previousTotal)
		metric.Previous = &v
	}
	return metric
}

func (a *api) analyticsSummary(w http.ResponseWriter, r *http.Request) {
	a.serveAnalyticsSummary(w, r, "summary")
}

func (a *api) analyticsSalesSummary(w http.ResponseWriter, r *http.Request) {
	a.serveAnalyticsSummary(w, r, "sales")
}

func (a *api) analyticsAudience(w http.ResponseWriter, r *http.Request) {
	a.serveAnalyticsSummary(w, r, "audience")
}

func (a *api) serveAnalyticsSummary(w http.ResponseWriter, r *http.Request, report string) {
	w.Header().Set("Cache-Control", "no-store")
	tenant := companyID(r)
	if tenant == "" {
		fail(w, 403, "TENANT_REQUIRED", "Выберите компанию")
		return
	}
	branch := r.URL.Query().Get("branchId")
	if branch != "" {
		var id pgtype.UUID
		if err := id.Scan(branch); err != nil || len(branch) != 36 {
			fail(w, 404, "BRANCH_NOT_FOUND", "Филиал не найден")
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	tx, err := a.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить аналитику")
		return
	}
	defer tx.Rollback(ctx)
	var zone string
	var asOf time.Time
	err = tx.QueryRow(ctx, `SELECT timezone,transaction_timestamp() FROM companies WHERE id=$1 AND deleted_at IS NULL`, tenant).Scan(&zone, &asOf)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 403, "TENANT_REQUIRED", "Выберите компанию")
		return
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить аналитику")
		return
	}
	loc, err := time.LoadLocation(zone)
	if err != nil || zone == "" || zone == "Local" {
		fail(w, 500, "INVALID_COMPANY_TIMEZONE", "Неверный часовой пояс компании")
		return
	}
	if branch != "" {
		var exists bool
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM branches WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL)`, tenant, branch).Scan(&exists)
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить аналитику")
			return
		}
		if !exists {
			fail(w, 404, "BRANCH_NOT_FOUND", "Филиал не найден")
			return
		}
	}
	q := r.URL.Query()
	period, err := resolveSummaryRange(asOf, loc, q.Get("period"), q.Get("from"), q.Get("to"))
	if err != nil {
		fail(w, 422, "INVALID_ANALYTICS_PERIOD", "Проверьте выбранный период")
		return
	}
	balanceAllowed := identity(r).Role == "super_admin"
	if report == "summary" && !balanceAllowed {
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM company_memberships m JOIN role_permissions p ON p.role=m.role WHERE m.company_id=$1 AND m.user_id=$2 AND m.status='active' AND p.permission='bonus_liability.read')`, tenant, identity(r).Subject).Scan(&balanceAllowed)
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось проверить права")
			return
		}
	}
	salesAllowed := false
	if report != "audience" && posIntegrationsEnabled() {
		err = tx.QueryRow(ctx, `SELECT coalesce((SELECT lower(trim(plan_code)) IN ('pro','business','enterprise') FROM subscriptions WHERE company_id=$1 AND status IN ('trial','active','past_due') ORDER BY created_at DESC,id DESC LIMIT 1),false)`, tenant).Scan(&salesAllowed)
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось проверить доступ к аналитике")
			return
		}
	}
	var data any
	if report == "sales" {
		if !posIntegrationsEnabled() {
			fail(w, 503, "POS_INTEGRATIONS_DISABLED", "Интеграция POS временно недоступна")
			return
		}
		if !salesAllowed {
			fail(w, 403, "PLAN_UPGRADE_REQUIRED", "Аналитика продаж доступна на тарифе Pro")
			return
		}
		data, err = readAnalyticsSalesSummary(ctx, tx, tenant, branch, period, asOf)
	} else if report == "audience" {
		data, err = readAnalyticsAudience(ctx, tx, tenant, branch, period, asOf)
	} else {
		var summary analyticsSummaryResponse
		summary, err = readAnalyticsSummary(ctx, tx, tenant, branch, period, asOf, balanceAllowed)
		summary.Capabilities.Sales = salesAllowed
		data = summary
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить аналитику")
		return
	}
	if err = tx.Commit(ctx); err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить аналитику")
		return
	}
	write(w, http.StatusOK, envelope{Success: true, Data: data})
}
