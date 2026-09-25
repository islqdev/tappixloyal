package httpapi

import (
	"context"
	"net/http"
)

func (a *api) campaignChannelEnabled(ctx context.Context, companyID, channel string) bool {
	if channel != "email" && channel != "telegram" {
		return false
	}
	if !a.moduleIncluded(ctx, companyID, channel) {
		return false
	}
	var enabled bool
	err := a.db.QueryRow(ctx, `SELECT m.is_core OR coalesce(cm.enabled,false) FROM modules m LEFT JOIN company_modules cm ON cm.module_code=m.code AND cm.company_id=$1 WHERE m.code=$2`, companyID, channel).Scan(&enabled)
	return err == nil && enabled
}

func (a *api) requireCampaignModule(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, _ := r.Context().Value(identityKey).(tokenClaims)
		if claims.Role == "super_admin" || a.campaignChannelEnabled(r.Context(), claims.CompanyID, "email") || a.campaignChannelEnabled(r.Context(), claims.CompanyID, "telegram") {
			next.ServeHTTP(w, r)
			return
		}
		fail(w, 403, "PLAN_UPGRADE_REQUIRED", "Рассылки недоступны на текущем тарифе")
	})
}
