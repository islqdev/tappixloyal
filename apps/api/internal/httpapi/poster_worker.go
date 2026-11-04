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
		SELECT company_id,id,'poster_reconciliation','transactions','poster-daily:'||id||':'||current_date,jsonb_build_object('date',current_date)
		FROM integration_connections WHERE provider='poster' AND status IN('active','degraded') AND deleted_at IS NULL
		AND (last_sync_at IS NULL OR last_sync_at<now()-interval '20 hours') ON CONFLICT DO NOTHING`)
	return err
}

func processNextPosterJob(ctx context.Context, db *pgxpool.Pool, key []byte, client *http.Client) error {
	if !posIntegrationsEnabled() {
		return nil
	}
	var jobID, companyID, connectionID, jobType, externalAccount string
	var encrypted []byte
	var config json.RawMessage
	err := db.QueryRow(ctx, `UPDATE integration_jobs SET status='processing',started_at=now(),attempts=attempts+1
		WHERE id=(SELECT j.id FROM integration_jobs j JOIN integration_connections c ON c.id=j.connection_id
			WHERE c.provider='poster' AND j.job_type LIKE 'poster_%' AND j.status IN('pending','failed') AND j.available_at<=now()
			ORDER BY j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1)
		RETURNING id,company_id,connection_id,job_type`).Scan(&jobID, &companyID, &connectionID, &jobType)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	err = db.QueryRow(ctx, `SELECT encrypted_credentials,config,coalesce(external_account_id,'') FROM integration_connections WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL`, companyID, connectionID).Scan(&encrypted, &config, &externalAccount)
	if err != nil {
		return finishPosterJob(ctx, db, jobID, err)
	}
	plaintext, err := decryptIntegrationSecret(key, encrypted)
	if err != nil {
		return finishPosterJob(ctx, db, jobID, err)
	}
	credentials := map[string]string{}
	if err = json.Unmarshal(plaintext, &credentials); err != nil {
		return finishPosterJob(ctx, db, jobID, err)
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
	if err != nil {
		return finishPosterJob(ctx, db, jobID, err)
	}
	resultJSON, _ := json.Marshal(result)
	_, err = db.Exec(ctx, `UPDATE integration_jobs SET status='succeeded',completed_at=now(),last_error=NULL,result=$2 WHERE id=$1`, jobID, resultJSON)
	if err == nil {
		failed, _ := result["failed"].(int)
		if failed > 0 {
			_, err = db.Exec(ctx, `UPDATE integration_connections SET status='degraded',last_sync_at=now(),last_error_code='PARTIAL_SYNC',last_error_message=$3,updated_at=now() WHERE id=$1 AND company_id=$2`, connectionID, companyID, fmt.Sprintf("%d records require attention", failed))
		} else {
			_, err = db.Exec(ctx, `UPDATE integration_connections SET status='active',last_connected_at=coalesce(last_connected_at,now()),last_sync_at=now(),last_error_code=NULL,last_error_message=NULL,updated_at=now() WHERE id=$1 AND company_id=$2`, connectionID, companyID)
		}
	}
	return err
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
	service := posintegration.NewService(db)
	// The event type is supplied by the webhook caller and therefore cannot
	// authorize a refund. The transaction status below came from a fresh,
	// authenticated Poster API request and is the only trusted signal here.
	isRefund := posterTransactionIsRefund(transaction.Status)
	result := map[string]any{"externalId": externalID, "eventType": eventType}
	if isRefund {
		var originalID string
		var remaining float64
		err = db.QueryRow(ctx, `SELECT t.id,t.net_amount-coalesce((SELECT sum(r.net_amount) FROM sales_transactions r WHERE r.company_id=t.company_id AND r.original_transaction_id=t.id),0)
			FROM sales_transactions t WHERE t.company_id=$1 AND t.provider='poster' AND t.external_id=$2 AND t.original_transaction_id IS NULL`, connection.CompanyID, externalID).Scan(&originalID, &remaining)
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
			refunded, refundErr := service.Refund(ctx, posintegration.RefundInput{CompanyID: connection.CompanyID, OriginalID: originalID, ExternalID: "return:" + externalID + ":" + eventID, Amount: remaining, Reason: "Возврат Poster"})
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
	_, err = db.Exec(ctx, `UPDATE webhook_deliveries SET status='succeeded',attempts=attempts+1,processed_at=now(),last_error=NULL WHERE endpoint_id=$1 AND event_id=$2 AND direction='inbound'`, endpointID, eventID)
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

func finishPosterJob(ctx context.Context, db *pgxpool.Pool, jobID string, cause error) error {
	_, err := db.Exec(ctx, `UPDATE integration_jobs SET status=CASE WHEN attempts>=max_attempts THEN 'dead' ELSE 'failed' END,last_error=$2,available_at=now()+make_interval(secs=>least(3600,power(2,attempts)::integer)) WHERE id=$1`, jobID, truncate(cause.Error(), 4000))
	if err == nil && strings.Contains(cause.Error(), "invalid encrypted secret") {
		// A ciphertext created with a different encryption key cannot be retried
		// successfully. Surface an actionable connection state instead of keeping
		// the integration looking active while every worker retry fails.
		_, err = db.Exec(ctx, `UPDATE integration_connections c SET status='error',last_error_code='CREDENTIALS_INVALID',last_error_message='Credentials must be reconnected',updated_at=now() WHERE c.id=(SELECT connection_id FROM integration_jobs WHERE id=$1)`, jobID)
	}
	if err == nil {
		_, err = db.Exec(ctx, `UPDATE webhook_deliveries d SET status=CASE WHEN j.attempts>=j.max_attempts THEN 'dead' ELSE 'failed' END,
			attempts=j.attempts,last_error=$2,processed_at=CASE WHEN j.attempts>=j.max_attempts THEN now() ELSE NULL END
			FROM integration_jobs j WHERE j.id=$1 AND j.job_type='poster_webhook_transaction' AND d.endpoint_id=(j.payload->>'endpointId')::uuid AND d.event_id=j.payload->>'eventId' AND d.direction='inbound'`, jobID, truncate(cause.Error(), 4000))
	}
	return errors.Join(cause, err)
}

func importPosterLocations(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection) (map[string]any, error) {
	locations, err := adapter.ListLocations(ctx, connection)
	if err != nil {
		return nil, err
	}
	for _, location := range locations {
		_, err = db.Exec(ctx, `INSERT INTO integration_location_mappings(company_id,connection_id,external_location_id,external_location_name,status)
			VALUES($1,$2,$3,$4,'unmapped') ON CONFLICT(connection_id,external_location_id) DO UPDATE SET external_location_name=excluded.external_location_name,updated_at=now()`, connection.CompanyID, connection.ID, location.ExternalID, location.Name)
		if err != nil {
			return nil, err
		}
	}
	return map[string]any{"imported": len(locations)}, nil
}

func importPosterCustomers(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection) (map[string]any, error) {
	cursor, imported, linked, conflicts := "", 0, 0, 0
	for page := 0; page < 1000; page++ {
		batch, err := adapter.ImportCustomers(ctx, connection, cursor)
		if err != nil {
			return nil, err
		}
		for _, customer := range batch.Customers {
			imported++
			if customer.Phone == "" {
				_, err = db.Exec(ctx, `INSERT INTO integration_customer_links(company_id,connection_id,external_customer_id,status,match_method,metadata,last_synced_at)
					VALUES($1,$2,$3,'pending','external_id',jsonb_build_object('reason','missing_phone'),now()) ON CONFLICT(connection_id,external_customer_id) DO UPDATE SET status='pending',metadata=excluded.metadata,last_synced_at=now(),updated_at=now()`, connection.CompanyID, connection.ID, customer.ExternalID)
				conflicts++
				continue
			}
			var customerID string
			err = db.QueryRow(ctx, `INSERT INTO customers(company_id,first_name,last_name,phone) VALUES($1,$2,$3,$4)
				ON CONFLICT(company_id,phone) WHERE deleted_at IS NULL DO UPDATE SET updated_at=now() RETURNING id`, connection.CompanyID, customer.FirstName, customer.LastName, customer.Phone).Scan(&customerID)
			if err != nil {
				return nil, err
			}
			_, err = db.Exec(ctx, `INSERT INTO integration_customer_links(company_id,connection_id,customer_id,external_customer_id,normalized_phone,status,match_method,last_synced_at)
				VALUES($1,$2,$3,$4,$5,'linked','phone',now()) ON CONFLICT(connection_id,external_customer_id) DO UPDATE SET customer_id=excluded.customer_id,normalized_phone=excluded.normalized_phone,status='linked',match_method='phone',last_synced_at=now(),updated_at=now()`, connection.CompanyID, connection.ID, customerID, customer.ExternalID, customer.Phone)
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
	service := posintegration.NewService(db)
	created, duplicates, skipped, failed := 0, 0, 0, 0
	failures := []map[string]string{}
	for _, transaction := range batch.Transactions {
		if transaction.ExternalID == "<nil>" || transaction.ExternalID == "" || transaction.OccurredAt.IsZero() {
			skipped++
			continue
		}
		result, ingestErr := service.Ingest(ctx, transaction)
		if ingestErr != nil {
			failed++
			failures = append(failures, map[string]string{"externalId": transaction.ExternalID, "error": truncate(ingestErr.Error(), 240)})
			continue
		}
		if result.Duplicate {
			duplicates++
		} else {
			created++
		}
	}
	_, _ = db.Exec(ctx, `INSERT INTO integration_sync_cursors(company_id,connection_id,resource,cursor_value,watermark_at,last_success_at,last_attempt_at)
		VALUES($1,$2,'transactions',$3,now(),now(),now()) ON CONFLICT(connection_id,resource) DO UPDATE SET cursor_value=excluded.cursor_value,watermark_at=now(),last_success_at=now(),last_attempt_at=now(),updated_at=now()`, connection.CompanyID, connection.ID, batch.NextCursor)
	return map[string]any{"received": len(batch.Transactions), "processed": created + duplicates + skipped, "created": created, "updated": 0, "duplicates": duplicates, "skipped": skipped, "failed": failed, "failures": failures}, nil
}

func reconcilePoster(ctx context.Context, db *pgxpool.Pool, adapter *posintegration.PosterAdapter, connection posintegration.Connection) (map[string]any, error) {
	start := time.Now().AddDate(0, 0, -1).Truncate(24 * time.Hour)
	var runID string
	err := db.QueryRow(ctx, `INSERT INTO reconciliation_runs(company_id,connection_id,resource,status,range_start,range_end,started_at) VALUES($1,$2,'transactions','processing',$3,$4,now()) RETURNING id`, connection.CompanyID, connection.ID, start, time.Now()).Scan(&runID)
	if err != nil {
		return nil, err
	}
	result, syncErr := importPosterTransactions(ctx, db, adapter, connection, start.Format("20060102"))
	if syncErr != nil {
		_, _ = db.Exec(ctx, `UPDATE reconciliation_runs SET status='failed',last_error=$2,completed_at=now() WHERE id=$1`, runID, truncate(syncErr.Error(), 4000))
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
	_, err = db.Exec(ctx, `UPDATE reconciliation_runs SET status=$2,provider_count=$3,local_count=$4,missing_count=$5,repaired_count=$5,details=$6,completed_at=now() WHERE id=$1`, runID, status, received, duplicates+created, created, mustJSON(result))
	return map[string]any{"runId": runID, "providerCount": received, "processed": created + duplicates, "created": created, "skipped": result["skipped"], "failed": failed, "status": status}, err
}

func mustJSON(value any) json.RawMessage {
	encoded, _ := json.Marshal(value)
	return encoded
}
