package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type adminSubscriptionInput struct {
	Plan          string   `json:"plan"`
	Status        string   `json:"status"`
	Amount        float64  `json:"amount"`
	BillingPeriod string   `json:"billingPeriod"`
	PeriodEndsAt  string   `json:"periodEndsAt"`
	Modules       []string `json:"modules"`
	Reason        string   `json:"reason,omitempty"`
}
type companyStatusInput struct {
	Status string `json:"status"`
	Reason string `json:"reason"`
}

func (a *api) adminCompanyDetail(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var name, slug, status string
	err := a.db.QueryRow(r.Context(), `SELECT name,slug,status FROM companies WHERE id=$1 AND deleted_at IS NULL`, id).Scan(&name, &slug, &status)
	if err != nil {
		fail(w, 404, "COMPANY_NOT_FOUND", "Компания не найдена")
		return
	}
	var subscription adminSubscriptionInput
	var periodEnd *time.Time
	err = a.db.QueryRow(r.Context(), `SELECT plan_code,status,amount,billing_period,current_period_ends_at FROM subscriptions WHERE company_id=$1 ORDER BY created_at DESC LIMIT 1`, id).Scan(&subscription.Plan, &subscription.Status, &subscription.Amount, &subscription.BillingPeriod, &periodEnd)
	if errors.Is(err, pgx.ErrNoRows) {
		subscription = adminSubscriptionInput{Plan: "Starter", Status: "expired", BillingPeriod: "monthly"}
	} else if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить подписку")
		return
	}
	subscription.Status = effectiveSubscriptionReadStatus(subscription.Status, periodEnd, time.Now())
	if periodEnd != nil {
		subscription.PeriodEndsAt = periodEnd.Format("2006-01-02")
	}
	rows, err := a.db.Query(r.Context(), `SELECT module_code FROM company_modules WHERE company_id=$1 AND enabled ORDER BY module_code`, id)
	if err != nil {
		fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить модули компании")
		return
	}
	if rows != nil {
		defer rows.Close()
		for rows.Next() {
			var code string
			if err := rows.Scan(&code); err != nil {
				rows.Close()
				fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить модули компании")
				return
			}
			subscription.Modules = append(subscription.Modules, code)
		}
		rows.Close()
		if rows.Err() != nil {
			fail(w, 500, "INTERNAL_ERROR", "Не удалось загрузить модули компании")
			return
		}
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"id": id, "name": name, "slug": slug, "status": status, "subscription": subscription}})
}

func effectiveSubscriptionReadStatus(status string, ends *time.Time, now time.Time) string {
	if (status == "trial" || status == "active") && ends != nil && !ends.After(now) {
		return "expired"
	}
	return status
}

func (a *api) adminUpdateSubscription(w http.ResponseWriter, r *http.Request) {
	var in adminSubscriptionInput
	if !decode(w, r, &in) {
		return
	}
	if !validateSensitiveReason(w, &in.Reason) {
		return
	}
	if in.Plan == "" || in.Amount < 0 {
		fail(w, 422, "VALIDATION_ERROR", "Укажите тариф и корректную стоимость")
		return
	}
	validStatus := in.Status == "trial" || in.Status == "active" || in.Status == "past_due" || in.Status == "cancelled" || in.Status == "expired"
	if !validStatus {
		fail(w, 422, "VALIDATION_ERROR", "Некорректный статус подписки")
		return
	}
	if in.BillingPeriod == "" {
		in.BillingPeriod = "monthly"
	}
	if in.BillingPeriod == "annual" {
		in.BillingPeriod = "yearly"
	}
	if in.BillingPeriod != "monthly" && in.BillingPeriod != "yearly" {
		fail(w, 422, "VALIDATION_ERROR", "Период должен быть monthly или yearly")
		return
	}
	planCode := normalizePlanCode(in.Plan)
	if planCode == "" {
		fail(w, 422, "VALIDATION_ERROR", "Доступны тарифы Start, Pro и Business")
		return
	}
	if len(in.Modules) == 0 {
		in.Modules = defaultModulesForPlan(planCode)
	}
	priceColumn := "monthly_price"
	if in.BillingPeriod == "yearly" {
		priceColumn = "annual_price"
	}
	var currency string
	if err := a.db.QueryRow(r.Context(), `SELECT CASE WHEN $2='annual_price' THEN annual_price ELSE monthly_price END,currency FROM plans_v2 WHERE code=$1 AND status='active'`, planCode, priceColumn).Scan(&in.Amount, &currency); err != nil {
		fail(w, 422, "PLAN_NOT_AVAILABLE", "Выбранный тариф недоступен")
		return
	}
	if in.Status == "trial" {
		in.Amount = 0
	}
	var period any
	if in.PeriodEndsAt != "" || in.Status == "active" || in.Status == "trial" {
		now := time.Now().UTC()
		var ends time.Time
		if in.PeriodEndsAt != "" {
			var err error
			ends, err = time.Parse(time.RFC3339Nano, in.PeriodEndsAt)
			if err != nil {
				ends, err = time.Parse("2006-01-02", in.PeriodEndsAt)
			}
			if err != nil || ends.Year() < 1 {
				fail(w, 422, "VALIDATION_ERROR", "Укажите корректную конечную дату подписки")
				return
			}
		} else if in.Status == "trial" {
			ends = now.AddDate(0, 0, 7)
		} else if in.BillingPeriod == "yearly" {
			ends = now.AddDate(1, 0, 0)
		} else {
			ends = now.AddDate(0, 1, 0)
		}
		ends = ends.UTC().Truncate(time.Microsecond)
		if (in.Status == "active" || in.Status == "trial") && !ends.After(now) {
			fail(w, 422, "VALIDATION_ERROR", "Дата окончания активной или пробной подписки должна быть в будущем")
			return
		}
		period = ends
		in.PeriodEndsAt = ends.Format(time.RFC3339Nano)
	}
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось начать операцию")
		return
	}
	defer tx.Rollback(r.Context())
	var company string
	err = tx.QueryRow(r.Context(), `SELECT id FROM companies WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, r.PathValue("id")).Scan(&company)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "COMPANY_NOT_FOUND", "Компания не найдена")
		return
	}
	var before map[string]any
	if err == nil {
		_, err = tx.Exec(r.Context(), `SELECT id FROM subscriptions WHERE company_id=$1 FOR UPDATE`, company)
	}
	if err == nil {
		_, err = tx.Exec(r.Context(), `SELECT module_code FROM company_modules WHERE company_id=$1 FOR UPDATE`, company)
	}
	if err == nil {
		err = tx.QueryRow(r.Context(), subscriptionAuditSnapshot, company).Scan(&before)
	}
	if err != nil {
		fail(w, 500, "SUBSCRIPTION_UPDATE_FAILED", "Не удалось загрузить подписку")
		return
	}
	_, err = tx.Exec(r.Context(), `UPDATE subscriptions SET status='cancelled',cancelled_at=now(),updated_at=now() WHERE company_id=$1 AND status IN('trial','active','past_due')`, r.PathValue("id"))
	if err == nil {
		_, err = tx.Exec(r.Context(), `INSERT INTO subscriptions(company_id,plan_code,status,amount,currency,billing_period,current_period_ends_at) VALUES($1,$2,$3,$4,$5,$6,$7)`, r.PathValue("id"), planCode, in.Status, in.Amount, currency, in.BillingPeriod, period)
	}
	if err == nil {
		_, err = tx.Exec(r.Context(), `UPDATE company_modules SET enabled=false,updated_at=now() WHERE company_id=$1 AND module_code NOT IN('core')`, r.PathValue("id"))
	}
	if err == nil {
		for _, code := range in.Modules {
			_, err = tx.Exec(r.Context(), `INSERT INTO company_modules(company_id,module_code,enabled) VALUES($1,$2,true) ON CONFLICT(company_id,module_code) DO UPDATE SET enabled=true,updated_at=now()`, r.PathValue("id"), code)
			if err != nil {
				break
			}
		}
	}
	var after map[string]any
	if err == nil {
		err = tx.QueryRow(r.Context(), subscriptionAuditSnapshot, company).Scan(&after)
	}
	if err == nil {
		err = appendSensitiveAudit(r, tx, company, "platform.subscription.updated", "company", company, in.Reason, before, after)
	}
	if err != nil || tx.Commit(r.Context()) != nil {
		fail(w, 500, "SUBSCRIPTION_UPDATE_FAILED", "Не удалось обновить подписку")
		return
	}
	write(w, 200, envelope{Success: true, Data: in})
}

func normalizePlanCode(plan string) string {
	switch strings.ToLower(strings.TrimSpace(plan)) {
	case "start", "starter":
		return "starter"
	case "pro", "growth":
		return "growth"
	case "business", "enterprise":
		return "pro"
	default:
		return ""
	}
}

func normalizeStoredPlanCode(plan string) string {
	switch strings.ToLower(strings.TrimSpace(plan)) {
	case "start", "starter":
		return "starter"
	case "growth":
		return "growth"
	case "business", "enterprise", "pro":
		return "pro"
	default:
		return ""
	}
}

func defaultModulesForPlan(plan string) []string {
	modules := []string{"core", "crm", "loyalty", "reviews"}
	if plan == "growth" || plan == "pro" {
		modules = append(modules, "analytics", "website", "booking", "email", "sms", "telegram", "partnerships")
	}
	if plan == "pro" {
		modules = append(modules, "api")
	}
	return modules
}
func (a *api) adminUpdateCompanyStatus(w http.ResponseWriter, r *http.Request) {
	var in companyStatusInput
	if !decode(w, r, &in) {
		return
	}
	if !validateSensitiveReason(w, &in.Reason) {
		return
	}
	if in.Status != "active" && in.Status != "blocked" && in.Status != "archived" {
		fail(w, 422, "VALIDATION_ERROR", "Некорректный статус компании")
		return
	}
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось начать операцию")
		return
	}
	defer tx.Rollback(r.Context())
	var before string
	err = tx.QueryRow(r.Context(), `SELECT status FROM companies WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, r.PathValue("id")).Scan(&before)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "COMPANY_NOT_FOUND", "Компания не найдена")
		return
	}
	if err == nil {
		_, err = tx.Exec(r.Context(), `UPDATE companies SET status=$2,updated_at=now() WHERE id=$1 AND deleted_at IS NULL`, r.PathValue("id"), in.Status)
	}
	if err == nil {
		err = appendSensitiveAudit(r, tx, r.PathValue("id"), "platform.company.status_changed", "company", r.PathValue("id"), in.Reason, map[string]any{"status": before}, map[string]any{"status": in.Status})
	}
	if err != nil || tx.Commit(r.Context()) != nil {
		fail(w, 500, "COMPANY_STATUS_UPDATE_FAILED", "Не удалось обновить статус компании")
		return
	}
	write(w, 200, envelope{Success: true, Data: in})
}

const subscriptionAuditSnapshot = `SELECT jsonb_build_object(
	'subscriptions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'plan',plan_code,'status',status,'amount',amount,'currency',currency,'billingPeriod',billing_period,'periodEndsAt',current_period_ends_at) ORDER BY created_at,id) FROM subscriptions WHERE company_id=$1),'[]'::jsonb),
	'modules',coalesce((SELECT jsonb_agg(module_code ORDER BY module_code) FROM company_modules WHERE company_id=$1 AND enabled),'[]'::jsonb))`
