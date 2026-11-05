package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type reportWorkerTiming struct{ lease, renewal, timeout time.Duration }

var defaultReportWorkerTiming = reportWorkerTiming{30 * time.Second, 5 * time.Second, 5 * time.Minute}

type reportDeliveryConfig struct {
	Channel, Name string
	Recipients    []string
}
type reportClaim struct {
	id, company, schedule, format, token string
	config                               reportDeliveryConfig
	data                                 []byte
	artifact                             []byte
	filename, mime                       string
	conn                                 *pgx.Conn
}

// Session locks also protect a live delivery whose heartbeat is delayed. They
// disappear on process/session loss; the lease then permits crash recovery.
// The ownership session sits outside the work pool so it cannot starve delivery
// or completion, including with MaxConns=1. Each claim uses one extra database
// connection. Closing it explicitly releases all session locks.
func (r *reportClaim) release() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = r.conn.Close(ctx)
}

func recoverReportRuns(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, `WITH candidates AS MATERIALIZED (
 SELECT id FROM report_runs WHERE
 (status='processing' AND coalesce(lease_expires_at,started_at+interval '2 minutes',created_at+interval '2 minutes')<clock_timestamp())
 OR (status='queued' AND attempts>=3)
 ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED
 ), recovered AS (
 UPDATE report_runs rr SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
 error='Предыдущая попытка не завершилась',next_attempt_at=now(),
 completed_at=CASE WHEN attempts>=3 THEN now() ELSE NULL END,lease_token=NULL,lease_expires_at=NULL
 WHERE rr.id IN (SELECT id FROM candidates WHERE pg_try_advisory_xact_lock(hashtextextended(id::text,73119059)))
 RETURNING schedule_id,company_id,status,error
 ) UPDATE report_schedules rs SET last_status=r.status,last_error=r.error,last_run_at=now(),updated_at=now()
 FROM recovered r WHERE rs.id=r.schedule_id AND rs.company_id=r.company_id`)
	return err
}

func claimReportRun(ctx context.Context, db *pgxpool.Pool, lease time.Duration) (*reportClaim, error) {
	conn, err := pgx.ConnectConfig(ctx, db.Config().ConnConfig.Copy())
	if err != nil {
		return nil, err
	}
	r := &reportClaim{conn: conn}
	defer func() {
		if err != nil {
			r.release()
		}
	}()
	tx, err := conn.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(context.Background())
	var config []byte
	err = tx.QueryRow(ctx, `SELECT rr.id,rr.company_id,rr.schedule_id,rr.format,
 coalesce(rr.delivery_config,jsonb_build_object('Channel',rs.channel,'Name',rs.name,'Recipients',rs.recipients)),
 rr.delivery_data,rr.artifact,coalesce(rr.filename,''),coalesce(rr.mime_type,'')
 FROM report_runs rr JOIN report_schedules rs ON rs.id=rr.schedule_id AND rs.company_id=rr.company_id
 JOIN companies c ON c.id=rr.company_id AND c.status='active' AND c.deleted_at IS NULL
 WHERE rr.status='queued' AND rr.attempts<3 AND rr.next_attempt_at<=now()
 ORDER BY rr.next_attempt_at,rr.created_at FOR UPDATE OF rr SKIP LOCKED LIMIT 1`).Scan(&r.id, &r.company, &r.schedule, &r.format, &config, &r.data, &r.artifact, &r.filename, &r.mime)
	if err != nil {
		return nil, err
	}
	var locked bool
	err = tx.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1,73119059))`, r.id).Scan(&locked)
	if err != nil {
		return nil, err
	}
	if !locked {
		err = errors.New("report delivery still owned")
		return nil, err
	}
	if err = json.Unmarshal(config, &r.config); err != nil {
		return nil, err
	}
	err = tx.QueryRow(ctx, `UPDATE report_runs SET status='processing',attempts=attempts+1,started_at=now(),error=NULL,
 lease_token=gen_random_uuid(),lease_expires_at=clock_timestamp()+$2*interval '1 microsecond',delivery_config=$3
 WHERE id=$1 RETURNING lease_token`, r.id, lease.Microseconds(), config).Scan(&r.token)
	if err != nil {
		return nil, err
	}
	err = tx.Commit(ctx)
	if err != nil {
		return nil, err
	}
	return r, nil
}

func processNextReportRun(ctx context.Context, db *pgxpool.Pool, secret string) bool {
	return processNextReportRunWithTiming(ctx, db, secret, defaultReportWorkerTiming)
}

func processNextReportRunWithTiming(ctx context.Context, db *pgxpool.Pool, secret string, timing reportWorkerTiming) bool {
	ctx, cancel := context.WithTimeout(ctx, timing.timeout)
	defer cancel()
	if err := recoverReportRuns(ctx, db); err != nil {
		return false
	}
	r, err := claimReportRun(ctx, db, timing.lease)
	if err != nil {
		return false
	}
	defer r.release()
	// Renewal uses the lock-owning session, so a lost connection cancels delivery.
	heartbeatCtx, stop := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(timing.renewal)
		defer ticker.Stop()
		for {
			select {
			case <-heartbeatCtx.Done():
				return
			case <-ticker.C:
				tag, err := r.conn.Exec(heartbeatCtx, `UPDATE report_runs SET lease_expires_at=clock_timestamp()+$3*interval '1 microsecond'
    WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp()
    AND EXISTS(SELECT 1 FROM companies WHERE id=report_runs.company_id AND status='active' AND deleted_at IS NULL)`, r.id, r.token, timing.lease.Microseconds())
				if err != nil || tag.RowsAffected() != 1 {
					cancel()
					return
				}
			}
		}
	}()
	status, detail := runClaimedReport(ctx, db, r, secret)
	stop()
	<-done
	// A canceled delivery still records a bounded retry, using its original fence.
	finishCtx, finishCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer finishCancel()
	if err := finishReportRun(finishCtx, db, r, status, detail); err != nil {
		slog.Error("report run update failed", "report_run_id", r.id, "error", err)
	}
	return true
}

func runClaimedReport(ctx context.Context, db *pgxpool.Pool, r *reportClaim, secret string) (string, string) {
	var data reportData
	var err error
	if len(r.data) > 0 {
		err = json.Unmarshal(r.data, &data)
	} else {
		data, err = loadReportData(ctx, db, r.company)
	}
	if err != nil {
		return "failed", err.Error()
	}
	if r.artifact == nil {
		r.artifact, r.filename, r.mime, err = renderReport(r.format, data)
		if err != nil {
			return "failed", err.Error()
		}
	}
	r.data, _ = json.Marshal(data)
	tag, err := db.Exec(ctx, `UPDATE report_runs SET artifact=$3,filename=$4,mime_type=$5,delivery_data=$6
 WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp()`, r.id, r.token, r.artifact, r.filename, r.mime, r.data)
	if err != nil {
		return "failed", err.Error()
	}
	if tag.RowsAffected() != 1 {
		return "failed", "report ownership lost"
	}
	if len(r.config.Recipients) > 20 {
		return "failed", "Допускается не более 20 получателей отчёта"
	}
	if len(r.config.Recipients) == 0 {
		return "skipped", "Получатели не указаны"
	}
	for _, recipient := range r.config.Recipients {
		eventID := reportRecipientEventID(r.id, r.config.Channel, recipient)
		var acknowledged bool
		err = db.QueryRow(ctx, `SELECT delivered_recipients ? $3 FROM report_runs
   WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp()
   AND EXISTS(SELECT 1 FROM companies WHERE id=report_runs.company_id AND status='active' AND deleted_at IS NULL)`, r.id, r.token, eventID).Scan(&acknowledged)
		if err != nil {
			return "failed", "report ownership or company access lost"
		}
		if acknowledged {
			continue
		}
		status, detail := deliverReport(ctx, db, r.company, r.id, secret, r.config.Channel, []string{recipient}, r.config.Name, data, r.artifact, r.filename, r.mime)
		if status != "sent" {
			return status, detail
		}
		// SMTP has an unavoidable acceptance-before-commit crash window. Persist
		// each success immediately; webhook receivers can deduplicate the stable ID.
		tag, err = db.Exec(ctx, `UPDATE report_runs SET delivered_recipients=delivered_recipients||jsonb_build_object($3::text,true)
   WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp()`, r.id, r.token, eventID)
		if err != nil {
			return "failed", err.Error()
		}
		if tag.RowsAffected() != 1 {
			return "failed", "report ownership lost"
		}
	}
	return "sent", ""
}

func reportRecipientEventID(run, channel, recipient string) string {
	sum := sha256.Sum256([]byte(channel + "\x00" + recipient))
	return run + ":" + hex.EncodeToString(sum[:])
}

func finishReportRun(ctx context.Context, db *pgxpool.Pool, r *reportClaim, status, detail string) error {
	// Updating the schedule in the same statement makes both writes conditional
	// on the fence. A late worker cannot overwrite a reclaimed run or schedule.
	_, err := db.Exec(ctx, `WITH finished AS (
 UPDATE report_runs SET status=CASE WHEN $3='failed' AND attempts<3 THEN 'queued' ELSE $3 END,
 error=nullif($4,''),completed_at=CASE WHEN $3='failed' AND attempts<3 THEN NULL ELSE now() END,
 next_attempt_at=CASE WHEN $3='failed' AND attempts<3 THEN now()+attempts*interval '1 minute' ELSE next_attempt_at END,
 lease_token=NULL,lease_expires_at=NULL
 WHERE id=$1 AND lease_token=$2 AND status='processing' AND lease_expires_at>clock_timestamp()
 RETURNING schedule_id,company_id,status,error
 ) UPDATE report_schedules rs SET last_run_at=now(),last_status=f.status,last_error=f.error,updated_at=now()
 FROM finished f WHERE rs.id=f.schedule_id AND rs.company_id=f.company_id`, r.id, r.token, status, detail)
	return err
}
