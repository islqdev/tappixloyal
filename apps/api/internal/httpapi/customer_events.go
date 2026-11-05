package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// appendCustomerEvent is the canonical write path for customer-facing product
// events. Idempotency makes webhook and operation retries safe.
func appendCustomerEvent(r *http.Request, tx pgx.Tx, companyID, customerID, eventType, branchID, idempotencyKey string, properties map[string]any) error {
	return appendCustomerEventCtx(r.Context(), tx, companyID, customerID, eventType, branchID, idempotencyKey, properties)
}

// appendCustomerEventCtx is the same write path for callers without a request —
// background workers record customer events too.
func appendCustomerEventCtx(ctx context.Context, tx pgx.Tx, companyID, customerID, eventType, branchID, idempotencyKey string, properties map[string]any) error {
	payload, err := json.Marshal(properties)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `WITH inserted AS (
		INSERT INTO customer_events(company_id,customer_id,event_type,branch_id,source,properties,idempotency_key)
		VALUES($1,$2,$3,nullif($4,'')::uuid,'tappix',$5::jsonb,nullif($6,''))
		ON CONFLICT(company_id,idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id
	) INSERT INTO integration_jobs(company_id,connection_id,job_type,resource,idempotency_key,payload)
	SELECT $1,NULL,'analytics_projection','customer_event','analytics:event:'||id::text,jsonb_build_object('eventId',id,'eventType',$3::text) FROM inserted
	ON CONFLICT DO NOTHING`, companyID, customerID, eventType, branchID, payload, idempotencyKey)
	return err
}

func resolveEventBranch(r *http.Request, tx pgx.Tx, tenant, requested string) (string, error) {
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	if requested != "" {
		var id string
		err := tx.QueryRow(r.Context(), `SELECT b.id FROM branches b WHERE b.company_id=$1 AND b.id=$2 AND b.deleted_at IS NULL AND b.is_active AND ($3<>'employee' OR b.id=(SELECT branch_id FROM users WHERE company_id=$1 AND id=$4))`, tenant, requested, claims.Role, claims.Subject).Scan(&id)
		return id, err
	}
	var id string
	err := tx.QueryRow(r.Context(), `SELECT coalesce(branch_id::text,'') FROM users WHERE company_id=$1 AND id=$2`, tenant, claims.Subject).Scan(&id)
	return id, err
}

func (a *api) customerTimeline(w http.ResponseWriter, r *http.Request) {
	page, ok := readPage(w, r)
	if !ok {
		return
	}
	rows, err := a.db.Query(r.Context(), `SELECT e.id,e.event_type,e.occurred_at,coalesce(e.source,''),e.properties,coalesce(b.name,'')
		FROM customer_events e LEFT JOIN branches b ON b.id=e.branch_id AND b.company_id=e.company_id
		WHERE e.company_id=$1 AND e.customer_id=$2 AND EXISTS(SELECT 1 FROM customers c WHERE c.id=e.customer_id AND c.company_id=$1 AND c.deleted_at IS NULL)
 AND ($3::timestamptz IS NULL OR (e.occurred_at,e.id)<($3,$4::uuid))
 ORDER BY e.occurred_at DESC,e.id DESC LIMIT $5`, companyID(r), r.PathValue("id"), page.at, page.id, page.limit+1)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить события клиента")
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, eventType, source, branch string
		var occurred time.Time
		var properties map[string]any
		if err := rows.Scan(&id, &eventType, &occurred, &source, &properties, &branch); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить события клиента")
			return
		}
		items = append(items, map[string]any{"id": id, "type": eventType, "occurredAt": occurred, "source": source, "branch": branch, "properties": properties})
	}
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить события клиента")
		return
	}
	writePage(w, items, page.limit, "occurredAt")
}
