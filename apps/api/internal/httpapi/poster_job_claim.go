package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

// Each attempt gets two minutes, at most 5,000 records/50 customer pages, and
// 100 retained per-record errors. One extra HTTP probe may confirm an exact
// record boundary; a nonempty probe fails before writing any extra record.
const posterJobTimeout = 2 * time.Minute
const posterJobRecords = 5000
const posterJobPages = posterJobRecords / posintegration.PosterCustomerPageSize
const posterFailureDetails = 100

var errPosterOwnership = errors.New("Poster job ownership or access lost")

type posterJobTiming struct{ lease, renewal, timeout time.Duration }

var defaultPosterJobTiming = posterJobTiming{30 * time.Second, 5 * time.Second, posterJobTimeout}

type posterJobContextKey struct{}
type posterJobClaim struct {
	id, company, connection, kind, token string
	encrypted                            []byte
	config                               json.RawMessage
	account                              string
	owner                                *pgx.Conn
}

func posterClaim(ctx context.Context) *posterJobClaim {
	r, _ := ctx.Value(posterJobContextKey{}).(*posterJobClaim)
	return r
}
func (r *posterJobClaim) close() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = r.owner.Close(ctx)
}

func recoverPosterJobs(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, `WITH candidates AS MATERIALIZED (
 SELECT j.id FROM integration_jobs j JOIN integration_connections c ON c.id=j.connection_id AND c.company_id=j.company_id
 WHERE c.provider='poster' AND j.job_type LIKE 'poster_%' AND (
 (j.status='processing' AND coalesce(j.lease_expires_at,j.started_at+interval '2 minutes',j.created_at+interval '2 minutes')<clock_timestamp())
 OR (j.status IN('pending','failed') AND j.attempts>=j.max_attempts))
 ORDER BY j.created_at LIMIT 50 FOR UPDATE OF j SKIP LOCKED), recovered AS (
 UPDATE integration_jobs j SET status=CASE WHEN attempts>=max_attempts THEN 'dead' ELSE 'failed' END,
 available_at=now(),completed_at=CASE WHEN attempts>=max_attempts THEN now() ELSE NULL END,
 last_error='Previous Poster attempt did not complete',lease_token=NULL,lease_expires_at=NULL
 WHERE j.id IN(SELECT id FROM candidates WHERE pg_try_advisory_xact_lock(hashtextextended(id::text,73119060)))
 RETURNING id,company_id,connection_id,job_type,payload,status,attempts,last_error), reconciled AS (
 UPDATE reconciliation_runs r SET status='failed',completed_at=now(),last_error='Poster attempt abandoned'
 FROM recovered j WHERE r.company_id=j.company_id AND r.connection_id=j.connection_id
 AND r.status='processing' AND r.details->>'posterJobId'=j.id::text RETURNING r.id)
 UPDATE webhook_deliveries d SET status=j.status,attempts=j.attempts,last_error=j.last_error,
 processed_at=CASE WHEN j.status='dead' THEN now() ELSE NULL END
 FROM recovered j WHERE j.job_type='poster_webhook_transaction' AND d.direction='inbound' AND d.company_id=j.company_id
 AND d.endpoint_id::text=j.payload->>'endpointId' AND d.event_id=j.payload->>'eventId'
 AND EXISTS(SELECT 1 FROM webhook_endpoints w WHERE w.id=d.endpoint_id AND w.company_id=j.company_id AND w.connection_id=j.connection_id)`)
	return err
}

func claimPosterJob(ctx context.Context, db *pgxpool.Pool, lease time.Duration) (*posterJobClaim, error) {
	// One extra ownership connection per active job, outside the caller's pool.
	// The canonical service guards its own transaction on a pooled connection,
	// so a MaxConns=1 pool can still make progress.
	owner, err := pgx.ConnectConfig(ctx, db.Config().ConnConfig.Copy())
	if err != nil {
		return nil, err
	}
	r := &posterJobClaim{owner: owner}
	defer func() {
		if err != nil {
			r.close()
		}
	}()
	tx, err := owner.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	err = tx.QueryRow(ctx, `SELECT j.id,j.company_id,j.connection_id,j.job_type,c.encrypted_credentials,c.config,coalesce(c.external_account_id,'')
 FROM integration_jobs j JOIN integration_connections c ON c.id=j.connection_id AND c.company_id=j.company_id
 JOIN companies co ON co.id=j.company_id
 WHERE c.provider='poster' AND c.status IN('active','degraded') AND c.deleted_at IS NULL
 AND co.status='active' AND co.deleted_at IS NULL AND j.job_type LIKE 'poster_%'
 AND coalesce((SELECT status IN('trial','active','past_due') AND (status='past_due' OR current_period_ends_at IS NULL OR current_period_ends_at>now())
 FROM subscriptions WHERE company_id=j.company_id ORDER BY created_at DESC,id DESC LIMIT 1),false)
 AND j.status IN('pending','failed') AND j.attempts<j.max_attempts AND j.available_at<=now()
 ORDER BY j.created_at FOR UPDATE OF j SKIP LOCKED FOR SHARE OF c,co LIMIT 1`).Scan(&r.id, &r.company, &r.connection, &r.kind, &r.encrypted, &r.config, &r.account)
	if err != nil {
		return nil, err
	}
	var locked bool
	err = tx.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1,73119060))`, r.id).Scan(&locked)
	if err != nil {
		return nil, err
	}
	if !locked {
		err = errPosterOwnership
		return nil, err
	}
	err = tx.QueryRow(ctx, `UPDATE integration_jobs SET status='processing',started_at=now(),completed_at=NULL,attempts=attempts+1,
 lease_token=gen_random_uuid(),lease_expires_at=clock_timestamp()+$2*interval '1 microsecond' WHERE id=$1 RETURNING lease_token`, r.id, lease.Microseconds()).Scan(&r.token)
	if err != nil {
		return nil, err
	}
	err = tx.Commit(ctx)
	if err != nil {
		return nil, err
	}

	return r, nil
}

func withPosterWrite(ctx context.Context, db *pgxpool.Pool, c posintegration.Connection, write func(pgx.Tx) error) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if r := posterClaim(ctx); r != nil {
		if r.company != c.CompanyID || r.connection != c.ID {
			return errPosterOwnership
		}
		_, err = tx.Exec(ctx, `SELECT guard_poster_job($1,$2,$3,$4)`, r.id, r.token, c.CompanyID, c.ID)
	} else {
		var id string
		err = tx.QueryRow(ctx, `SELECT c.id FROM integration_connections c JOIN companies co ON co.id=c.company_id
  WHERE c.id=$1 AND c.company_id=$2 AND c.provider='poster' AND c.status IN('active','degraded') AND c.deleted_at IS NULL
  AND co.status='active' AND co.deleted_at IS NULL FOR SHARE OF c,co`, c.ID, c.CompanyID).Scan(&id)
	}
	if err != nil {
		return err
	}
	if !subscriptionAllowsMutations(ctx, tx, c.CompanyID) {
		return posintegration.ErrSubscriptionInactive
	}
	if err = write(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// stopPosterRenewal waits before closing the ownership session. No goroutine
// may use a pgx connection concurrently with close or claim operations.
func (r *posterJobClaim) renew(ctx context.Context, cancel context.CancelFunc, timing posterJobTiming) func() {
	renewCtx, stop := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		ticker := time.NewTicker(timing.renewal)
		defer ticker.Stop()
		for {
			select {
			case <-renewCtx.Done():
				return
			case <-ticker.C:
				tag, err := r.owner.Exec(renewCtx, `UPDATE integration_jobs j SET lease_expires_at=clock_timestamp()+$3*interval '1 microsecond'
  WHERE j.id=$1 AND j.lease_token=$2 AND j.status='processing' AND j.lease_expires_at>clock_timestamp()
  AND EXISTS(SELECT 1 FROM integration_connections c JOIN companies co ON co.id=c.company_id
   WHERE c.id=j.connection_id AND c.company_id=j.company_id AND c.provider='poster' AND c.status IN('active','degraded')
   AND c.deleted_at IS NULL AND co.status='active' AND co.deleted_at IS NULL)`, r.id, r.token, timing.lease.Microseconds())
				if err != nil || tag.RowsAffected() != 1 {
					cancel()
					return
				}
			}
		}
	}()
	return func() { stop(); wg.Wait() }
}

func posterCanonicalService(ctx context.Context, db *pgxpool.Pool) (*posintegration.Service, error) {
	r := posterClaim(ctx)
	if r == nil {
		return nil, errPosterOwnership
	}
	return posintegration.NewServiceWithGuard(db, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `SELECT guard_poster_job($1,$2,$3,$4)`, r.id, r.token, r.company, r.connection)
		return err
	}), nil
}

// The job's connection must also own the actual sale being refunded. Check it
// under the canonical refund transaction's row locks, not only in a lookup.
func posterRefundService(ctx context.Context, db *pgxpool.Pool, originalID string) (*posintegration.Service, error) {
	r := posterClaim(ctx)
	if r == nil {
		return nil, errPosterOwnership
	}
	return posintegration.NewServiceWithGuard(db, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT guard_poster_job($1,$2,$3,$4)`, r.id, r.token, r.company, r.connection); err != nil {
			return err
		}
		var connection string
		if err := tx.QueryRow(ctx, `SELECT coalesce(integration_connection_id::text,'') FROM sales_transactions WHERE id=$1 AND company_id=$2 FOR UPDATE`, originalID, r.company).Scan(&connection); err != nil {
			return err
		}
		if connection != r.connection {
			return errPosterOwnership
		}
		return nil
	}), nil
}

func posterExec(ctx context.Context, db *pgxpool.Pool, c posintegration.Connection, sql string, args ...any) error {
	return withPosterWrite(ctx, db, c, func(tx pgx.Tx) error { _, err := tx.Exec(ctx, sql, args...); return err })
}
func posterGuardError(err error) bool {
	var pgErr *pgconn.PgError
	return errors.Is(err, errPosterOwnership) || (errors.As(err, &pgErr) && pgErr.Code == "55000")
}
func processPosterJobWithTiming(ctx context.Context, db *pgxpool.Pool, key []byte, client *http.Client, timing posterJobTiming) error {
	if !posIntegrationsEnabled() {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, timing.timeout)
	defer cancel()
	if err := recoverPosterJobs(ctx, db); err != nil {
		return err
	}
	r, err := claimPosterJob(ctx, db, timing.lease)
	if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, errPosterOwnership) {
		return nil
	}
	if err != nil {
		return err
	}
	defer r.close()
	ctx = context.WithValue(ctx, posterJobContextKey{}, r)
	stop := r.renew(ctx, cancel, timing)
	result, runErr := executePosterJob(ctx, db, key, client, r)
	stop()
	// Preserve the fence but detach cancellation so a timeout can durably fail.
	finishCtx, finishCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer finishCancel()
	if runErr != nil {
		return finishPosterJob(finishCtx, db, r.id, runErr)
	}
	c := posintegration.Connection{CompanyID: r.company, ID: r.connection}
	return withPosterWrite(finishCtx, db, c, func(tx pgx.Tx) error {
		if _, err := tx.Exec(finishCtx, `UPDATE integration_jobs SET status='succeeded',completed_at=now(),last_error=NULL,result=$3,lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND lease_token=$2`, r.id, r.token, mustJSON(result)); err != nil {
			return err
		}
		failed, _ := result["failed"].(int)
		if failed > 0 {
			_, err := tx.Exec(finishCtx, `UPDATE integration_connections SET status='degraded',last_sync_at=now(),last_error_code='PARTIAL_SYNC',last_error_message=$3,updated_at=now() WHERE id=$1 AND company_id=$2`, r.connection, r.company, fmt.Sprintf("%d records require attention", failed))
			return err
		}
		_, err := tx.Exec(finishCtx, `UPDATE integration_connections SET status='active',last_connected_at=coalesce(last_connected_at,now()),last_sync_at=now(),last_error_code=NULL,last_error_message=NULL,updated_at=now() WHERE id=$1 AND company_id=$2`, r.connection, r.company)
		return err
	})
}

func finishPosterJob(ctx context.Context, db *pgxpool.Pool, jobID string, cause error) error {
	r := posterClaim(ctx)
	if r == nil || r.id != jobID {
		return errors.Join(cause, errPosterOwnership)
	}
	c := posintegration.Connection{CompanyID: r.company, ID: r.connection}
	err := withPosterWrite(ctx, db, c, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE integration_jobs SET status=CASE WHEN attempts>=max_attempts THEN 'dead' ELSE 'failed' END,
  last_error=$3,available_at=now()+make_interval(secs=>least(3600,power(2,least(attempts,12)))::integer),
  completed_at=CASE WHEN attempts>=max_attempts THEN now() ELSE NULL END,lease_token=NULL,lease_expires_at=NULL
  WHERE id=$1 AND lease_token=$2`, r.id, r.token, truncate(cause.Error(), 4000)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE webhook_deliveries d SET status=CASE WHEN j.attempts>=j.max_attempts THEN 'dead' ELSE 'failed' END,
  attempts=j.attempts,last_error=$2,processed_at=CASE WHEN j.attempts>=j.max_attempts THEN now() ELSE NULL END
  FROM integration_jobs j WHERE j.id=$1 AND j.job_type='poster_webhook_transaction' AND d.company_id=j.company_id
  AND d.endpoint_id=(j.payload->>'endpointId')::uuid AND d.event_id=j.payload->>'eventId' AND d.direction='inbound'`, r.id, truncate(cause.Error(), 4000)); err != nil {
			return err
		}
		if strings.Contains(cause.Error(), "invalid encrypted secret") {
			_, err := tx.Exec(ctx, `UPDATE integration_connections SET status='error',last_error_code='CREDENTIALS_INVALID',last_error_message='Credentials must be reconnected',updated_at=now() WHERE id=$1 AND company_id=$2`, r.connection, r.company)
			return err
		}
		return nil
	})
	return errors.Join(cause, err)
}
