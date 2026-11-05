package httpapi

import (
	"context"
	"net/http"
	"time"
)

type customerHistorySummary struct {
	VisitCount          int64      `json:"visitCount"`
	LastVisitAt         *time.Time `json:"lastVisitAt"`
	AverageIntervalDays *float64   `json:"averageIntervalDays"`
}

// Initial requests retain both arrays. Continuations select one section so its
// cursor cannot accidentally skip records in the other independently sorted list.
func (a *api) customerAdminHistory(w http.ResponseWriter, r *http.Request) {
	page, ok := readPage(w, r)
	if !ok {
		return
	}
	section := r.URL.Query().Get("section")
	if (section != "" && section != "visits" && section != "bonuses") || (section == "" && page.at != nil) || !isUUID(r.PathValue("id")) {
		fail(w, 422, "INVALID_PAGINATION", "Укажите корректный раздел истории и курсор")
		return
	}
	ctx, tenant, customer := r.Context(), companyID(r), r.PathValue("id")
	data := map[string]any{"visits": []map[string]any{}, "bonuses": []map[string]any{}}
	pages := map[string]pagination{}
	if section == "" || section == "bonuses" {
		items, err := a.customerHistoryBonuses(ctx, tenant, customer, page)
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить бонусную историю")
			return
		}
		data["bonuses"], pages["bonuses"] = paginateItems(items, page.limit, "createdAt")
	}
	if section == "" || section == "visits" {
		items, err := a.customerHistoryVisits(ctx, tenant, customer, page)
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить посещения")
			return
		}
		data["visits"], pages["visits"] = paginateItems(items, page.limit, "createdAt")
	}
	if section == "" {
		var summary customerHistorySummary
		err := a.db.QueryRow(ctx, `SELECT count(*),max(v.created_at),
 CASE WHEN count(*)>1 THEN extract(epoch FROM (max(v.created_at)-min(v.created_at)))::float8/(count(*)-1)/86400 END
 FROM visits v WHERE v.company_id=$1 AND v.customer_id=$2
 AND EXISTS(SELECT 1 FROM customers c WHERE c.id=v.customer_id AND c.company_id=$1 AND c.deleted_at IS NULL)`, tenant, customer).Scan(&summary.VisitCount, &summary.LastVisitAt, &summary.AverageIntervalDays)
		if err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить показатели посещений")
			return
		}
		data["summary"] = summary
	}
	data["pagination"] = pages
	write(w, 200, envelope{Success: true, Data: data})
}

func (a *api) customerHistoryBonuses(ctx context.Context, tenant, customer string, page pageRequest) ([]map[string]any, error) {
	rows, err := a.db.Query(ctx, `SELECT l.id,l.operation,l.amount,l.balance_after,l.description,l.created_at
 FROM bonus_ledger l WHERE l.company_id=$1 AND l.customer_id=$2
 AND EXISTS(SELECT 1 FROM customers c WHERE c.id=l.customer_id AND c.company_id=$1 AND c.deleted_at IS NULL)
 AND ($3::timestamptz IS NULL OR (l.created_at,l.id)<($3,$4::uuid))
 ORDER BY l.created_at DESC,l.id DESC LIMIT $5`, tenant, customer, page.at, page.id, page.limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, operation, description string
		var amount, balance int
		var at time.Time
		if err := rows.Scan(&id, &operation, &amount, &balance, &description, &at); err != nil {
			return nil, err
		}
		items = append(items, map[string]any{"id": id, "operation": operation, "amount": amount, "balanceAfter": balance, "description": description, "createdAt": at})
	}
	return items, rows.Err()
}

func (a *api) customerHistoryVisits(ctx context.Context, tenant, customer string, page pageRequest) ([]map[string]any, error) {
	rows, err := a.db.Query(ctx, `SELECT v.id,v.points_added,coalesce(v.comment,''),v.created_at,
 coalesce(b.name,'Филиал недоступен'),coalesce(u.first_name,'System')
 FROM visits v LEFT JOIN branches b ON b.id=v.branch_id AND b.company_id=v.company_id
 LEFT JOIN users u ON u.id=v.employee_id AND u.company_id=v.company_id
 WHERE v.company_id=$1 AND v.customer_id=$2
 AND EXISTS(SELECT 1 FROM customers c WHERE c.id=v.customer_id AND c.company_id=$1 AND c.deleted_at IS NULL)
 AND ($3::timestamptz IS NULL OR (v.created_at,v.id)<($3,$4::uuid))
 ORDER BY v.created_at DESC,v.id DESC LIMIT $5`, tenant, customer, page.at, page.id, page.limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, comment, branch, employee string
		var points int
		var at time.Time
		if err := rows.Scan(&id, &points, &comment, &at, &branch, &employee); err != nil {
			return nil, err
		}
		items = append(items, map[string]any{"id": id, "pointsAdded": points, "comment": comment, "createdAt": at, "branch": branch, "employee": employee})
	}
	return items, rows.Err()
}
