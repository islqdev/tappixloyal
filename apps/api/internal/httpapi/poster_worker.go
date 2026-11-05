package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

func queuePosterDaily(ctx context.Context, db *pgxpool.Pool) error {
	if !posIntegrationsEnabled() {
		return nil
	}
	_, err := db.Exec(ctx, `INSERT INTO integration_jobs(company_id,connection_id,job_type,resource,idempotency_key,payload)
		SELECT c.company_id,c.id,'poster_reconciliation','transactions','poster-daily:'||c.id||':'||current_date,jsonb_build_object('date',current_date)
		FROM integration_connections c JOIN companies co ON co.id=c.company_id
		WHERE c.provider='poster' AND c.status IN('active','degraded') AND c.deleted_at IS NULL
		AND co.status='active' AND co.deleted_at IS NULL
 AND coalesce((SELECT status IN('trial','active','past_due') AND (status='past_due' OR current_period_ends_at IS NULL OR current_period_ends_at>now())
 FROM subscriptions WHERE company_id=c.company_id ORDER BY created_at DESC,id DESC LIMIT 1),false)
		AND (c.last_sync_at IS NULL OR c.last_sync_at<now()-interval '20 hours') FOR SHARE OF c,co ON CONFLICT DO NOTHING`)
	return err
}

func processNextPosterJob(ctx context.Context, db *pgxpool.Pool, key []byte, client *http.Client) error {
	if !posIntegrationsEnabled() {
		return nil
	}
	return processPosterJobWithTiming(ctx, db, key, client, defaultPosterJobTiming)
}

func executePosterJob(ctx context.Context, db *pgxpool.Pool, key []byte, client *http.Client, r *posterJobClaim) (map[string]any, error) {
	jobID, companyID, connectionID, jobType := r.id, r.company, r.connection, r.kind
	encrypted, config, externalAccount := r.encrypted, r.config, r.account
	plaintext, err := decryptIntegrationSecret(key, encrypted)
	if err != nil {
		return nil, err
	}
	credentials := map[string]string{}
	if err = json.Unmarshal(plaintext, &credentials); err != nil {
		return nil, err
	}
	connection := posintegration.Connection{ID: connectionID, CompanyID: companyID, Provider: "poster", ExternalAccountID: externalAccount, Config: config, Credentials: credentials}
	adapter := posintegration.NewPosterAdapter(client, envOr("POSTER_API_BASE_URL", "https://joinposter.com/api"))
	var result map[string]any
	switch jobType {
	case "poster_locations":
		result, err = importPosterLocations(ctx, db, adapter, connection)
	case "poster_customers":
		result, err = importPosterCustomers(ctx, db, adapter, connection)
	case "poster_transactions":
		result, err = importPosterTransactions(ctx, db, adapter, connection, time.Now().AddDate(0, 0, -90).Format("20060102"))
	case "poster_reconciliation":
		result, err = reconcilePoster(ctx, db, adapter, connection)
	case "poster_webhook_transaction":
		result, err = processPosterWebhookTransaction(ctx, db, adapter, connection, jobID)
	default:
		err = fmt.Errorf("unsupported Poster job type %s", jobType)
	}
	return result, err
}

func processPosterWebhookTransaction(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection, jobID string) (map[string]any, error) {
	var externalID, eventType, eventID, endpointID string
	err := db.QueryRow(ctx, `SELECT payload->>'externalId',payload->>'eventType',payload->>'eventId',payload->>'endpointId' FROM integration_jobs WHERE id=$1`, jobID).Scan(&externalID, &eventType, &eventID, &endpointID)
	if err != nil {
		return nil, err
	}
	transaction, err := adapter.GetTransaction(ctx, connection, externalID)
	if err != nil {
		return nil, err
	}
	service, err := posterCanonicalService(ctx, db)
	if err != nil {
		return nil, err
	}
	// The event type is supplied by the webhook caller and therefore cannot
	// authorize a refund. The transaction status below came from a fresh,
	// authenticated Poster API request and is the only trusted signal here.
	isRefund := posterTransactionIsRefund(transaction.Status)
	result := map[string]any{"externalId": externalID, "eventType": eventType}
	if isRefund {
		var originalID string
		var remaining float64
		err = db.QueryRow(ctx, `SELECT t.id,t.net_amount-coalesce((SELECT sum(r.net_amount) FROM sales_transactions r WHERE r.company_id=t.company_id AND r.original_transaction_id=t.id),0)
			FROM sales_transactions t WHERE t.company_id=$1 AND t.provider='poster' AND t.external_id=$2 AND t.original_transaction_id IS NULL AND t.integration_connection_id=$3`, connection.CompanyID, externalID, connection.ID).Scan(&originalID, &remaining)
		if errors.Is(err, pgx.ErrNoRows) {
			transaction.Status = "completed"
			transaction.Source = "poster_webhook_recovery"
			created, ingestErr := service.Ingest(ctx, transaction)
			if ingestErr != nil {
				return nil, ingestErr
			}
			originalID, remaining, err = created.TransactionID, transaction.NetAmount, nil
		}
		if err != nil {
			return nil, err
		}
		if remaining > 0 {
			refundService, guardErr := posterRefundService(ctx, db, originalID)
			if guardErr != nil {
				return nil, guardErr
			}
			refunded, refundErr := refundService.Refund(ctx, posintegration.RefundInput{CompanyID: connection.CompanyID, OriginalID: originalID, ExternalID: "return:" + externalID + ":" + eventID, Amount: remaining, Reason: "Возврат Poster"})
			if refundErr != nil {
				return nil, refundErr
			}
			result["refund"] = refunded
		} else {
			result["duplicate"] = true
		}
	} else {
		transaction.Status = "completed"
		transaction.Source = "poster_webhook"
		ingested, ingestErr := service.Ingest(ctx, transaction)
		if ingestErr != nil {
			return nil, ingestErr
		}
		result["transaction"] = ingested
	}
	err = posterExec(ctx, db, connection, `UPDATE webhook_deliveries SET status='succeeded',attempts=attempts+1,processed_at=now(),last_error=NULL WHERE endpoint_id=$1 AND event_id=$2 AND direction='inbound' AND company_id=$3`, endpointID, eventID, connection.CompanyID)
	return result, err
}

func posterTransactionIsRefund(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "cancelled", "refunded", "partially_refunded":
		return true
	default:
		return false
	}
}

func importPosterLocations(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection) (map[string]any, error) {
	locations, err := adapter.ListLocations(ctx, connection)
	if err != nil {
		return nil, err
	}
	for _, location := range locations {
		err = posterExec(ctx, db, connection, `INSERT INTO integration_location_mappings(company_id,connection_id,external_location_id,external_location_name,status)
			VALUES($1,$2,$3,$4,'unmapped') ON CONFLICT(connection_id,external_location_id) DO UPDATE SET external_location_name=excluded.external_location_name,updated_at=now()`, connection.CompanyID, connection.ID, location.ExternalID, location.Name)
		if err != nil {
			return nil, err
		}
	}
	return map[string]any{"imported": len(locations)}, nil
}

func importPosterCustomers(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection) (map[string]any, error) {
	cursor, imported, linked, conflicts := "", 0, 0, 0
	for page := 0; page <= posterJobPages; page++ {
		batch, err := adapter.ImportCustomers(ctx, connection, cursor)
		if err != nil {
			return nil, err
		}
		// A 51st empty probe distinguishes an exact 5,000-record import from
		// overflow. Its records are rejected before any additional local write.
		if page == posterJobPages {
			if len(batch.Customers) != 0 {
				return nil, errors.New("Poster customer import exceeds job record budget")
			}
			break
		}
		for _, customer := range batch.Customers {
			imported++
			if customer.Phone == "" {
				err = posterExec(ctx, db, connection, `INSERT INTO integration_customer_links(company_id,connection_id,external_customer_id,status,match_method,metadata,last_synced_at)
					VALUES($1,$2,$3,'pending','external_id',jsonb_build_object('reason','missing_phone'),now()) ON CONFLICT(connection_id,external_customer_id) DO UPDATE SET status='pending',metadata=excluded.metadata,last_synced_at=now(),updated_at=now()`, connection.CompanyID, connection.ID, customer.ExternalID)
				if err != nil {
					return nil, err
				}
				conflicts++
				continue
			}
			var customerID string
			err = withPosterWrite(ctx, db, connection, func(tx pgx.Tx) error {
				if _, err := checkCustomerCreationQuota(ctx, tx, connection.CompanyID, customer.Phone); err != nil {
					return err
				}
				if err := tx.QueryRow(ctx, `INSERT INTO customers(company_id,first_name,last_name,phone) VALUES($1,$2,$3,$4)
  ON CONFLICT(company_id,phone) WHERE deleted_at IS NULL DO UPDATE SET updated_at=now() RETURNING id`, connection.CompanyID, customer.FirstName, customer.LastName, customer.Phone).Scan(&customerID); err != nil {
					return err
				}
				_, err := tx.Exec(ctx, `INSERT INTO integration_customer_links(company_id,connection_id,customer_id,external_customer_id,normalized_phone,status,match_method,last_synced_at)
  VALUES($1,$2,$3,$4,$5,'linked','phone',now()) ON CONFLICT(connection_id,external_customer_id) DO UPDATE SET customer_id=excluded.customer_id,normalized_phone=excluded.normalized_phone,status='linked',match_method='phone',last_synced_at=now(),updated_at=now()`, connection.CompanyID, connection.ID, customerID, customer.ExternalID, customer.Phone)
				return err
			})
			if err != nil {
				return nil, err
			}
			linked++
		}
		if batch.NextCursor == "" {
			break
		}
		cursor = batch.NextCursor
	}
	return map[string]any{"imported": imported, "linked": linked, "pending": conflicts}, nil
}

func importPosterTransactions(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection, cursor string) (map[string]any, error) {
	batch, err := adapter.ImportTransactions(ctx, connection, cursor)
	if err != nil {
		return nil, err
	}
	service, err := posterCanonicalService(ctx, db)
	if err != nil {
		return nil, err
	}
	created, duplicates, skipped, failed := 0, 0, 0, 0
	failures := []map[string]string{}
	for _, transaction := range batch.Transactions {
		if transaction.ExternalID == "<nil>" || transaction.ExternalID == "" || transaction.OccurredAt.IsZero() {
			skipped++
			continue
		}
		result, ingestErr := service.Ingest(ctx, transaction)
		if ingestErr != nil {
			if ctx.Err() != nil || posterGuardError(ingestErr) {
				return nil, ingestErr
			}
			failed++
			if len(failures) < posterFailureDetails {
				failures = append(failures, map[string]string{"externalId": truncate(transaction.ExternalID, 240), "error": truncate(ingestErr.Error(), 240)})
			}
			continue
		}
		if result.Duplicate {
			duplicates++
		} else {
			created++
		}
	}
	err = posterExec(ctx, db, connection, `INSERT INTO integration_sync_cursors(company_id,connection_id,resource,cursor_value,watermark_at,last_success_at,last_attempt_at)
		VALUES($1,$2,'transactions',$3,now(),now(),now()) ON CONFLICT(connection_id,resource) DO UPDATE SET cursor_value=excluded.cursor_value,watermark_at=now(),last_success_at=now(),last_attempt_at=now(),updated_at=now()`, connection.CompanyID, connection.ID, batch.NextCursor)
	if err != nil {
		return nil, err
	}
	return map[string]any{"received": len(batch.Transactions), "processed": created + duplicates + skipped, "created": created, "updated": 0, "duplicates": duplicates, "skipped": skipped, "failed": failed, "failures": failures}, nil
}

func reconcilePoster(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection) (map[string]any, error) {
	start := time.Now().AddDate(0, 0, -1).Truncate(24 * time.Hour)
	var runID string
	details := map[string]any{}
	if r := posterClaim(ctx); r != nil {
		details["posterJobId"] = r.id
	}
	err := withPosterWrite(ctx, db, connection, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO reconciliation_runs(company_id,connection_id,resource,status,range_start,range_end,started_at,details) VALUES($1,$2,'transactions','processing',$3,$4,now(),$5) RETURNING id`, connection.CompanyID, connection.ID, start, time.Now(), mustJSON(details)).Scan(&runID)
	})
	if err != nil {
		return nil, err
	}
	result, syncErr := importPosterTransactions(ctx, db, adapter, connection, start.Format("20060102"))
	if syncErr != nil {
		_ = posterExec(ctx, db, connection, `UPDATE reconciliation_runs SET status='failed',last_error=$2,completed_at=now() WHERE id=$1`, runID, truncate(syncErr.Error(), 4000))
		return nil, syncErr
	}
	received, _ := result["received"].(int)
	duplicates, _ := result["duplicates"].(int)
	created, _ := result["created"].(int)
	failed, _ := result["failed"].(int)
	status := "succeeded"
	if failed > 0 {
		status = "partial"
	}
	err = posterExec(ctx, db, connection, `UPDATE reconciliation_runs SET status=$2,provider_count=$3,local_count=$4,missing_count=$5,repaired_count=$5,details=details||$6::jsonb,completed_at=now() WHERE id=$1`, runID, status, received, duplicates+created, created, mustJSON(result))
	return map[string]any{"runId": runID, "providerCount": received, "processed": created + duplicates, "created": created, "skipped": result["skipped"], "failed": failed, "status": status}, err
}

func mustJSON(value any) json.RawMessage {
	encoded, _ := json.Marshal(value)
	return encoded
}
