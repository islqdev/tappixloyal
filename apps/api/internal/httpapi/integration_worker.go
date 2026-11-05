package httpapi

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func StartIntegrationWorkers(ctx context.Context, db *pgxpool.Pool, encryptionSecret string) {
	key := integrationEncryptionKey(encryptionSecret)
	client := newWebhookClient()
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		daily := time.NewTicker(time.Hour)
		defer ticker.Stop()
		defer daily.Stop()
		_ = queuePosterDaily(ctx, db)
		for {
			if err := fanoutOutbox(ctx, db); err != nil && ctx.Err() == nil {
				slog.Warn("integration outbox fanout failed", "error", err)
			}
			if err := deliverNextWebhook(ctx, db, key, client); err != nil && ctx.Err() == nil {
				slog.Warn("outbound webhook delivery failed", "error", err)
			}
			if err := processNextPosterJob(ctx, db, key, client); err != nil && ctx.Err() == nil {
				slog.Warn("Poster synchronization failed", "error", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-daily.C:
				_ = queuePosterDaily(ctx, db)
			case <-ticker.C:
			}
		}
	}()
}

func fanoutOutbox(ctx context.Context, db *pgxpool.Pool) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `SELECT id,company_id,event_type,payload FROM outbox_events
		WHERE status IN ('pending','failed') AND available_at<=now() AND company_id IS NOT NULL
		ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 50`)
	if err != nil {
		return err
	}
	type event struct {
		id, companyID, eventType string
		payload                  json.RawMessage
	}
	events := []event{}
	for rows.Next() {
		var item event
		if err = rows.Scan(&item.id, &item.companyID, &item.eventType, &item.payload); err != nil {
			rows.Close()
			return err
		}
		events = append(events, item)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, item := range events {
		_, err = tx.Exec(ctx, `INSERT INTO webhook_deliveries(company_id,endpoint_id,outbox_event_id,event_type,event_id,direction,payload)
			SELECT $1::uuid,id,$2::uuid,$3::varchar,$2::uuid::text,'outbound',$4::jsonb FROM webhook_endpoints
			WHERE company_id=$1 AND direction='outbound' AND status='active' AND deleted_at IS NULL
			AND (cardinality(event_types)=0 OR $3=ANY(event_types)) ON CONFLICT DO NOTHING`, item.companyID, item.id, item.eventType, item.payload)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE outbox_events SET status='sent',attempts=attempts+1,processed_at=now(),last_error=NULL WHERE id=$1`, item.id)
		if err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// Execution (including claim/validation/body reads) and finalization are bounded
// separately. The lease exceeds their combined budget; it is never renewed.
// Fencing protects database state after a pause/crash. A receiver may still have
// accepted a request whose acknowledgement was lost, so delivery is at least once.
const (
	webhookJobTimeout    = 30 * time.Second
	webhookFinishTimeout = 5 * time.Second
	webhookLeaseDuration = 45 * time.Second
)

var errWebhookClaimLost = errors.New("webhook delivery claim expired or superseded")

type webhookDeliveryClaim struct {
	id, companyID, endpointID, targetURL, eventType, eventID, token string
	payload                                                         json.RawMessage
	encrypted                                                       []byte
	attempts, maxAttempts                                           int
}

func claimNextWebhook(ctx context.Context, db *pgxpool.Pool) (*webhookDeliveryClaim, error) {
	// Exhausted claims must become terminal even if the endpoint was subsequently
	// paused/deleted. SKIP LOCKED and a batch cap keep concurrent sweepers bounded.
	_, err := db.Exec(ctx, `UPDATE webhook_deliveries SET status='dead',processed_at=clock_timestamp(),
		lease_token=NULL,lease_until=NULL,last_error='webhook attempt limit reached',response_body=NULL
		WHERE id IN (SELECT id FROM webhook_deliveries WHERE direction='outbound' AND attempts>=max_attempts
		AND (status IN ('pending','failed') OR (status='processing' AND (lease_until IS NULL OR lease_until<=clock_timestamp())))
		ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 50)`)
	if err != nil {
		return nil, errors.New("webhook exhausted claim cleanup failed")
	}
	var claim webhookDeliveryClaim
	err = db.QueryRow(ctx, `UPDATE webhook_deliveries d
		SET status='processing',attempts=d.attempts+1,lease_token=gen_random_uuid(),
		lease_until=clock_timestamp()+make_interval(secs=>$1),processed_at=NULL
		FROM webhook_endpoints e WHERE d.id=(
			SELECT d2.id FROM webhook_deliveries d2
			JOIN webhook_endpoints e2 ON e2.id=d2.endpoint_id AND e2.company_id=d2.company_id
			JOIN companies c ON c.id=d2.company_id AND c.status='active' AND c.deleted_at IS NULL
			WHERE d2.direction='outbound' AND d2.attempts<d2.max_attempts
			AND ((d2.status IN ('pending','failed') AND d2.next_attempt_at<=clock_timestamp())
			 OR (d2.status='processing' AND (d2.lease_until IS NULL OR d2.lease_until<=clock_timestamp())))
			AND e2.direction='outbound' AND e2.status='active' AND e2.deleted_at IS NULL
			ORDER BY d2.next_attempt_at,d2.id FOR UPDATE OF d2 SKIP LOCKED LIMIT 1)
		AND e.id=d.endpoint_id AND e.company_id=d.company_id
		RETURNING d.id,d.company_id,d.endpoint_id,e.url,e.encrypted_secret,d.event_type,d.event_id,d.payload,
		d.attempts,d.max_attempts,d.lease_token`, webhookLeaseDuration.Seconds()).Scan(
		&claim.id, &claim.companyID, &claim.endpointID, &claim.targetURL, &claim.encrypted,
		&claim.eventType, &claim.eventID, &claim.payload, &claim.attempts, &claim.maxAttempts, &claim.token)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, errors.New("webhook delivery claim failed")
	}
	return &claim, nil
}

func deliverNextWebhook(ctx context.Context, db *pgxpool.Pool, key []byte, client *http.Client) error {
	jobCtx, cancel := context.WithTimeout(ctx, webhookJobTimeout)
	defer cancel()
	claim, err := claimNextWebhook(jobCtx, db)
	if err != nil || claim == nil {
		return err
	}
	finish := func(responseStatus int, message string) error {
		// Persist a cancellation/timeout failure even when jobCtx has expired.
		finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), webhookFinishTimeout)
		defer cancel()
		return finishWebhookDelivery(finishCtx, db, claim, responseStatus, message)
	}
	secret, err := decryptIntegrationSecret(key, claim.encrypted)
	if err != nil {
		return finish(0, "webhook secret decryption failed")
	}
	if err = validateOutboundURL(jobCtx, claim.targetURL); err != nil {
		return finish(0, "webhook URL rejected")
	}
	timestamp := fmt.Sprintf("%d", time.Now().Unix())
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(timestamp + "."))
	_, _ = mac.Write(claim.payload)
	signature := hex.EncodeToString(mac.Sum(nil))
	req, err := http.NewRequestWithContext(jobCtx, http.MethodPost, claim.targetURL, bytes.NewReader(claim.payload))
	if err != nil {
		return finish(0, "webhook request creation failed")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Tappix-Webhooks/1.0")
	req.Header.Set("X-Tappix-Event", claim.eventType)
	req.Header.Set("X-Tappix-Event-ID", claim.eventID)
	// Stable across all claims of this endpoint delivery. Receivers must opt in
	// to deduplication; this does not guarantee external exactly-once effects.
	req.Header.Set("Idempotency-Key", claim.id)
	req.Header.Set("X-Tappix-Timestamp", timestamp)
	req.Header.Set("X-Tappix-Signature", "sha256="+signature)
	response, err := client.Do(req)
	if err != nil {
		// *url.Error includes the target URL (possibly query credentials).
		return finish(0, "webhook request failed")
	}
	defer response.Body.Close()
	// Never persist arbitrary receiver bodies: they may echo credentials.
	if _, err = io.Copy(io.Discard, io.LimitReader(response.Body, 16<<10)); err != nil {
		return finish(response.StatusCode, "webhook response read failed")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return finish(response.StatusCode, fmt.Sprintf("webhook endpoint returned HTTP %d", response.StatusCode))
	}
	return finish(response.StatusCode, "")
}

func finishWebhookDelivery(ctx context.Context, db *pgxpool.Pool, claim *webhookDeliveryClaim, responseStatus int, message string) error {
	status := "succeeded"
	if message != "" {
		status = "failed"
		if claim.attempts >= claim.maxAttempts {
			status = "dead"
		}
	}
	// One statement fences BOTH the delivery result and endpoint counters. A
	// stale worker cannot change either, even if a newer claim has completed.
	var endpointID string
	err := db.QueryRow(ctx, `WITH finished AS (
		UPDATE webhook_deliveries SET status=$5::varchar,response_status=nullif($6,0),response_body=NULL,last_error=nullif($7,''),
		lease_token=NULL,lease_until=NULL,
		next_attempt_at=CASE WHEN $5='failed' THEN clock_timestamp()+make_interval(secs=>least(3600,power(2,least(attempts,12))::integer)) ELSE next_attempt_at END,
		processed_at=CASE WHEN $5 IN ('succeeded','dead') THEN clock_timestamp() ELSE NULL END
		WHERE id=$1 AND company_id=$2 AND endpoint_id=$3 AND direction='outbound'
		AND status='processing' AND lease_token=$4::uuid AND lease_until>clock_timestamp()
		RETURNING endpoint_id,company_id)
		UPDATE webhook_endpoints e SET
		failure_count=CASE WHEN $5='succeeded' THEN 0 ELSE failure_count+1 END,
		last_delivery_at=clock_timestamp(),last_success_at=CASE WHEN $5='succeeded' THEN clock_timestamp() ELSE last_success_at END,
		last_error=nullif($7,''),status=CASE WHEN $5<>'succeeded' AND failure_count+1>=20 THEN 'error' ELSE status END,
		updated_at=clock_timestamp()
		FROM finished f WHERE e.id=f.endpoint_id AND e.company_id=f.company_id RETURNING e.id`,
		claim.id, claim.companyID, claim.endpointID, claim.token, status, responseStatus, message).Scan(&endpointID)
	if errors.Is(err, pgx.ErrNoRows) {
		return errWebhookClaimLost
	}
	if err != nil {
		return errors.New("webhook delivery finalization failed")
	}
	return nil
}
