package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type reportWorkerFixture struct {
	db                     *pgxpool.Pool
	company, schedule, run string
	recipients             []string
}
type reportRoundTrip func(*http.Request) (*http.Response, error)

func (f reportRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func reportResponse(r *http.Request, code int) *http.Response {
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("")), Request: r}
}

// authFixture creates a private schema on explicitly supplied disposable PG/Redis.
// This fixture never reads application DSNs or calls a real delivery service.
func newReportWorkerFixture(t *testing.T, targets int, transport reportRoundTrip) *reportWorkerFixture {
	t.Helper()
	a, _, company := authFixture(t)
	if err := a.redis.Ping(t.Context()).Err(); err != nil {
		t.Fatal(err)
	}
	f := &reportWorkerFixture{db: a.db, company: company}
	_, err := f.db.Exec(t.Context(), `ALTER TABLE companies ADD COLUMN name text DEFAULT 'Synthetic report';
 ALTER TABLE customers ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN total_visits int DEFAULT 0;
 CREATE TABLE visits(company_id uuid,customer_id uuid,created_at timestamptz);
 CREATE TABLE sales_transactions(company_id uuid,status text,occurred_at timestamptz,net_amount numeric,customer_id uuid);
 CREATE TABLE bonus_lots(company_id uuid,status text,remaining_amount numeric,issued_amount numeric,monetary_value numeric,expires_at timestamptz);
 CREATE TABLE campaign_conversions(company_id uuid,conversion_type text,conversion_value numeric,occurred_at timestamptz);
 CREATE TABLE report_schedules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES companies(id),name text,channel text,recipients jsonb,format text DEFAULT 'csv',last_run_at timestamptz,last_status text,last_error text,updated_at timestamptz);
 CREATE TABLE webhook_endpoints(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,url text,encrypted_secret bytea,status text);`)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"000031_report_delivery.up.sql", "000033_report_automatic_retry.up.sql", "000059_report_delivery_lease.up.sql"} {
		raw, err := os.ReadFile(filepath.Join("../../migrations", name))
		if err != nil {
			t.Fatal(err)
		}
		if _, err = f.db.Exec(t.Context(), string(raw)); err != nil {
			t.Fatal(err)
		}
	}
	encrypted, err := encryptIntegrationSecret(integrationEncryptionKey("report-fixture"), []byte("synthetic-secret"))
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < targets; i++ {
		var id string
		if err = f.db.QueryRow(t.Context(), `INSERT INTO webhook_endpoints(company_id,url,encrypted_secret,status) VALUES($1,$2,$3,'active') RETURNING id`, company, fmt.Sprintf("https://93.184.216.34/recipient-%d", i), encrypted).Scan(&id); err != nil {
			t.Fatal(err)
		}
		f.recipients = append(f.recipients, id)
	}
	recipients, _ := json.Marshal(f.recipients)
	if err = f.db.QueryRow(t.Context(), `INSERT INTO report_schedules(company_id,name,channel,recipients) VALUES($1,'Synthetic report','webhook',$2) RETURNING id`, company, recipients).Scan(&f.schedule); err != nil {
		t.Fatal(err)
	}
	if err = f.db.QueryRow(t.Context(), `INSERT INTO report_runs(company_id,schedule_id,idempotency_key,status,format) VALUES($1,$2,'synthetic-run','queued','csv') RETURNING id`, company, f.schedule).Scan(&f.run); err != nil {
		t.Fatal(err)
	}
	original := reportWebhookClient
	reportWebhookClient = &http.Client{Transport: transport, Timeout: 10 * time.Second}
	t.Cleanup(func() { reportWebhookClient = original })
	return f
}
func (f *reportWorkerFixture) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := f.db.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}
func (f *reportWorkerFixture) state(t *testing.T) (string, int) {
	t.Helper()
	var status string
	var attempts int
	if err := f.db.QueryRow(t.Context(), `SELECT status,attempts FROM report_runs WHERE id=$1`, f.run).Scan(&status, &attempts); err != nil {
		t.Fatal(err)
	}
	return status, attempts
}

func TestReportWorkerLiveLongDeliveryNotReclaimed(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
		once.Do(func() { close(entered) })
		select {
		case <-release:
			return reportResponse(r, 200), nil
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	})
	done := make(chan bool, 1)
	go func() { done <- processNextReportRun(t.Context(), f.db, "report-fixture") }()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("delivery not started")
	}
	f.exec(t, `UPDATE report_runs SET started_at=now()-interval '3 minutes' WHERE id=$1`, f.run)
	ctx, cancel := context.WithTimeout(t.Context(), 150*time.Millisecond)
	second := processNextReportRun(ctx, f.db, "report-fixture")
	cancel()
	close(release)
	<-done
	if second {
		t.Error("live long report delivery was reclaimed by a second worker")
	}
	if status, attempts := f.state(t); status != "sent" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
}

func TestReportWorkerRetryRetainsAcknowledgedRecipients(t *testing.T) {
	var mu sync.Mutex
	calls := map[string]int{}
	f := newReportWorkerFixture(t, 2, func(r *http.Request) (*http.Response, error) {
		mu.Lock()
		defer mu.Unlock()
		calls[r.URL.Path]++
		if r.URL.Path == "/recipient-1" && calls[r.URL.Path] == 1 {
			return reportResponse(r, 503), nil
		}
		return reportResponse(r, 200), nil
	})
	processNextReportRun(t.Context(), f.db, "report-fixture")
	if status, attempts := f.state(t); status != "queued" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
	f.exec(t, `UPDATE report_runs SET next_attempt_at=now() WHERE id=$1`, f.run)
	processNextReportRun(t.Context(), f.db, "report-fixture")
	if status, attempts := f.state(t); status != "sent" || attempts != 2 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
	if calls["/recipient-0"] != 1 || calls["/recipient-1"] != 2 {
		t.Fatalf("acknowledged recipient resent: %v", calls)
	}
}

func (f *reportWorkerFixture) crashClaim(t *testing.T, r *reportClaim) {
	t.Helper()
	// Terminate the actual PostgreSQL session, releasing its session lock just
	// as a crashed process would. No mocked rollback or injected Go error.
	var terminated bool
	if err := f.db.QueryRow(t.Context(), `SELECT pg_terminate_backend($1)`, r.conn.PgConn().PID()).Scan(&terminated); err != nil || !terminated {
		t.Fatalf("terminate worker session: %v, %v", terminated, err)
	}
	r.release()
	f.exec(t, `UPDATE report_runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1`, f.run)
}

func TestReportWorkerRecoversAbandonedSession(t *testing.T) {
	calls := 0
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) { calls++; return reportResponse(r, 200), nil })
	abandoned, err := claimReportRun(t.Context(), f.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	f.crashClaim(t, abandoned)
	if !processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Fatal("abandoned report not recovered")
	}
	if status, attempts := f.state(t); status != "sent" || attempts != 2 || calls != 1 {
		t.Fatalf("status=%s attempts=%d calls=%d", status, attempts, calls)
	}
}

func TestReportWorkerCrashAttemptsAreBounded(t *testing.T) {
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
		t.Error("exhausted report delivered")
		return reportResponse(r, 200), nil
	})
	for attempt := 1; attempt <= 3; attempt++ {
		r, err := claimReportRun(t.Context(), f.db, time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		f.crashClaim(t, r)
		if err := recoverReportRuns(t.Context(), f.db); err != nil {
			t.Fatal(err)
		}
		want := "queued"
		if attempt == 3 {
			want = "failed"
		}
		if status, attempts := f.state(t); status != want || attempts != attempt {
			t.Fatalf("status=%s attempts=%d", status, attempts)
		}
	}
	if processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Fatal("fourth attempt claimed")
	}
	var last string
	var completed *time.Time
	if err := f.db.QueryRow(t.Context(), `SELECT rs.last_status,rr.completed_at FROM report_runs rr JOIN report_schedules rs ON rs.id=rr.schedule_id WHERE rr.id=$1`, f.run).Scan(&last, &completed); err != nil || last != "failed" || completed == nil {
		t.Fatalf("terminal schedule=%s completed=%v err=%v", last, completed, err)
	}
}

func TestReportWorkerStaleOwnerCannotWriteReclaimedRun(t *testing.T) {
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
		t.Error("stale worker sent a report")
		return reportResponse(r, 200), nil
	})
	stale, err := claimReportRun(t.Context(), f.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	f.crashClaim(t, stale)
	if err := recoverReportRuns(t.Context(), f.db); err != nil {
		t.Fatal(err)
	}
	current, err := claimReportRun(t.Context(), f.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer current.release()
	f.exec(t, `UPDATE report_runs SET artifact=$2,filename='current.csv',delivered_recipients='{"current":true}' WHERE id=$1`, f.run, []byte("current artifact"))
	f.exec(t, `UPDATE report_schedules SET last_status='processing',last_error='current worker' WHERE id=$1`, f.schedule)
	if status, _ := runClaimedReport(t.Context(), f.db, stale, "report-fixture"); status != "failed" {
		t.Fatalf("stale status=%s", status)
	}
	if err := finishReportRun(t.Context(), f.db, stale, "sent", "stale result"); err != nil {
		t.Fatal(err)
	}
	if err := finishReportRun(t.Context(), f.db, stale, "failed", "stale failure"); err != nil {
		t.Fatal(err)
	}
	var token, last, detail, filename string
	var artifact, acks []byte
	if err := f.db.QueryRow(t.Context(), `SELECT lease_token,artifact,filename,delivered_recipients,rs.last_status,rs.last_error FROM report_runs rr JOIN report_schedules rs ON rs.id=rr.schedule_id WHERE rr.id=$1`, f.run).Scan(&token, &artifact, &filename, &acks, &last, &detail); err != nil {
		t.Fatal(err)
	}
	if status, attempts := f.state(t); status != "processing" || attempts != 2 || token != current.token || string(artifact) != "current artifact" || filename != "current.csv" || string(acks) != `{"current": true}` || last != "processing" || detail != "current worker" {
		t.Fatalf("stale worker changed run/schedule: %s %d %s %s %s %s %s %s", status, attempts, token, artifact, filename, acks, last, detail)
	}
}

func TestReportWorkerRejectsInvalidTenant(t *testing.T) {
	for _, invalid := range []string{"blocked", "deleted", "cross-company schedule"} {
		t.Run(invalid, func(t *testing.T) {
			f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
				t.Error("invalid tenant delivered")
				return reportResponse(r, 200), nil
			})
			switch invalid {
			case "blocked":
				f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, f.company)
			case "deleted":
				f.exec(t, `UPDATE companies SET deleted_at=now() WHERE id=$1`, f.company)
			default:
				var other string
				if err := f.db.QueryRow(t.Context(), `INSERT INTO companies DEFAULT VALUES RETURNING id`).Scan(&other); err != nil {
					t.Fatal(err)
				}
				f.exec(t, `UPDATE report_runs SET company_id=$2 WHERE id=$1`, f.run, other)
			}
			if processNextReportRun(t.Context(), f.db, "report-fixture") {
				t.Fatal("invalid tenant claimed")
			}
			if status, attempts := f.state(t); status != "queued" || attempts != 0 {
				t.Fatalf("status=%s attempts=%d", status, attempts)
			}
		})
	}
}

func TestReportWorkerRenewsLeaseDuringDelivery(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
		close(entered)
		select {
		case <-release:
			return reportResponse(r, 200), nil
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	})
	done := make(chan bool, 1)
	timing := reportWorkerTiming{400 * time.Millisecond, 25 * time.Millisecond, 3 * time.Second}
	go func() { done <- processNextReportRunWithTiming(t.Context(), f.db, "report-fixture", timing) }()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("delivery not started")
	}
	var original time.Time
	if err := f.db.QueryRow(t.Context(), `SELECT lease_expires_at FROM report_runs WHERE id=$1`, f.run).Scan(&original); err != nil {
		t.Fatal(err)
	}
	// Wait beyond the initial lease, then check that actual renewal extended it.
	timer := time.NewTimer(time.Until(original) + 100*time.Millisecond)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-done:
		t.Fatal("delivery ended before initial lease expired")
	}
	var renewed time.Time
	if err := f.db.QueryRow(t.Context(), `SELECT lease_expires_at FROM report_runs WHERE id=$1`, f.run).Scan(&renewed); err != nil {
		t.Fatal(err)
	}
	if !renewed.After(original) {
		t.Errorf("lease was not renewed: %s -> %s", original, renewed)
	}
	if processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Error("live renewed report reclaimed")
	}
	close(release)
	<-done
	if status, attempts := f.state(t); status != "sent" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
}

func TestReportWorkerSessionLockProtectsOverdueHeartbeat(t *testing.T) {
	calls := 0
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
		calls++
		return reportResponse(r, 200), nil
	})
	r, err := claimReportRun(t.Context(), f.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	f.exec(t, `UPDATE report_runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1`, f.run)
	if processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Error("live lock owner reclaimed after delayed heartbeat")
	}
	if status, attempts := f.state(t); status != "processing" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
	if calls != 0 {
		t.Fatalf("overlapping deliveries: %d", calls)
	}
	r.release()
	if !processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Error("unlocked abandoned run not recovered")
	}
	if calls != 1 {
		t.Fatalf("recovered deliveries: %d", calls)
	}
}

func TestReportWorkerTotalDurationBounded(t *testing.T) {
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) { <-r.Context().Done(); return nil, r.Context().Err() })
	start := time.Now()
	if !processNextReportRunWithTiming(t.Context(), f.db, "report-fixture", reportWorkerTiming{time.Second, 25 * time.Millisecond, 200 * time.Millisecond}) {
		t.Fatal("report not claimed")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("job exceeded total deadline: %s", elapsed)
	}
	if status, attempts := f.state(t); status != "queued" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
}

func TestReportWorkerCrashRetainsAcknowledgmentsAndWebhookIdentity(t *testing.T) {
	calls := map[string]int{}
	ids := map[string]string{}
	payloads := map[string]string{}
	var abandoned *reportClaim
	var f *reportWorkerFixture
	f = newReportWorkerFixture(t, 2, func(r *http.Request) (*http.Response, error) {
		calls[r.URL.Path]++
		id := r.Header.Get("X-Tappix-Event-ID")
		if id == "" || r.Header.Get("Idempotency-Key") != id {
			t.Error("missing stable webhook idempotency")
		}
		payload, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		if previous := ids[r.URL.Path]; previous != "" && (previous != id || payloads[r.URL.Path] != string(payload)) {
			t.Error("webhook identity or payload changed on recovery")
		}
		ids[r.URL.Path] = id
		payloads[r.URL.Path] = string(payload)
		if r.URL.Path == "/recipient-1" && calls[r.URL.Path] == 1 {
			f.crashClaim(t, abandoned)
			return nil, io.ErrUnexpectedEOF
		}
		return reportResponse(r, 200), nil
	})
	var err error
	abandoned, err = claimReportRun(t.Context(), f.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if status, _ := runClaimedReport(t.Context(), f.db, abandoned, "report-fixture"); status != "failed" {
		t.Fatal("expected interrupted delivery")
	}
	var count int
	if err = f.db.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM jsonb_object_keys(delivered_recipients)) FROM report_runs WHERE id=$1`, f.run).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("durable successes=%d", count)
	}
	// Editing a schedule or underlying analytics must not alter an in-flight run.
	f.exec(t, `UPDATE report_schedules SET name='Edited',recipients='[]',channel='email' WHERE id=$1`, f.schedule)
	f.exec(t, `UPDATE companies SET name='Edited analytics' WHERE id=$1`, f.company)
	if !processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Fatal("crashed report not recovered")
	}
	if status, attempts := f.state(t); status != "sent" || attempts != 2 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
	if calls["/recipient-0"] != 1 || calls["/recipient-1"] != 2 || ids["/recipient-0"] == ids["/recipient-1"] {
		t.Fatalf("recipient acknowledgments/identities: %v %v", calls, ids)
	}
}

func TestReportWorkerLosingOwnershipCancelsDelivery(t *testing.T) {
	entered := make(chan struct{})
	calls := 0
	f := newReportWorkerFixture(t, 2, func(r *http.Request) (*http.Response, error) {
		calls++
		close(entered)
		<-r.Context().Done()
		return nil, r.Context().Err()
	})
	done := make(chan bool, 1)
	go func() {
		done <- processNextReportRunWithTiming(t.Context(), f.db, "report-fixture", reportWorkerTiming{time.Second, 20 * time.Millisecond, 3 * time.Second})
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("delivery not started")
	}
	f.exec(t, `UPDATE report_runs SET lease_token=gen_random_uuid(),error='new owner' WHERE id=$1`, f.run)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("ownership loss did not cancel active delivery")
	}
	var detail string
	var count int
	if err := f.db.QueryRow(t.Context(), `SELECT error,(SELECT count(*) FROM jsonb_object_keys(delivered_recipients)) FROM report_runs WHERE id=$1`, f.run).Scan(&detail, &count); err != nil {
		t.Fatal(err)
	}
	if detail != "new owner" || calls != 1 || count != 0 {
		t.Fatalf("stale owner changed state: error=%q calls=%d acknowledgments=%d", detail, calls, count)
	}
}

func TestReportWorkerLegacyAbandonedRunRecovers(t *testing.T) {
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) { return reportResponse(r, 200), nil })
	f.exec(t, `UPDATE report_runs SET status='processing',attempts=1,started_at=now()-interval '3 minutes' WHERE id=$1`, f.run)
	if !processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Fatal("legacy abandoned report stranded")
	}
	if status, attempts := f.state(t); status != "sent" || attempts != 2 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
}

func TestReportDeliveryLeaseMigrationRoundTrip(t *testing.T) {
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) { return reportResponse(r, 200), nil })
	for _, suffix := range []string{"down", "up"} {
		raw, err := os.ReadFile(filepath.Join("../../migrations", "000059_report_delivery_lease."+suffix+".sql"))
		if err != nil {
			t.Fatal(err)
		}
		f.exec(t, string(raw))
	}
	if !processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Fatal("report not claimed after migration round trip")
	}
	if status, attempts := f.state(t); status != "sent" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
}

func TestReportWorkerSingleConnectionPoolDelivers(t *testing.T) {
	calls := 0
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
		calls++
		return reportResponse(r, http.StatusOK), nil
	})
	cfg := f.db.Config()
	cfg.MaxConns = 1
	cfg.MinConns = 0
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	f.db = pool
	// The ownership session must leave the sole pooled connection available for
	// analytics, recipient acknowledgment, and final status/schedule writes.
	if !processNextReportRunWithTiming(t.Context(), pool, "report-fixture", reportWorkerTiming{time.Second, 20 * time.Millisecond, 500 * time.Millisecond}) {
		t.Fatal("single-connection worker did not claim the report")
	}
	if status, attempts := f.state(t); status != "sent" || attempts != 1 || calls != 1 {
		t.Fatalf("single-connection pool starved report delivery: status=%s attempts=%d calls=%d", status, attempts, calls)
	}
	var last string
	if err := pool.QueryRow(t.Context(), `SELECT last_status FROM report_schedules WHERE id=$1`, f.schedule).Scan(&last); err != nil || last != "sent" {
		t.Fatalf("single-connection schedule completion: status=%s err=%v", last, err)
	}
}

func TestReportWorkerRenewsWithSaturatedWorkPool(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	f := newReportWorkerFixture(t, 1, func(r *http.Request) (*http.Response, error) {
		close(entered)
		select {
		case <-release:
			return reportResponse(r, http.StatusOK), nil
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	})
	cfg := f.db.Config()
	cfg.MaxConns = 1
	cfg.MinConns = 0
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	claimed := false
	go func() {
		defer close(done)
		claimed = processNextReportRunWithTiming(ctx, pool, "report-fixture", reportWorkerTiming{400 * time.Millisecond, 25 * time.Millisecond, 3 * time.Second})
	}()
	defer func() { cancel(); <-done }()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("delivery not started with single-connection pool")
	}
	held, err := pool.Acquire(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer held.Release()
	// Saturate every slot in the work pool throughout more than one initial
	// lease. The independent ownership session must continue renewing it.
	var original, renewed time.Time
	if err = f.db.QueryRow(t.Context(), `SELECT lease_expires_at FROM report_runs WHERE id=$1`, f.run).Scan(&original); err != nil {
		t.Fatal(err)
	}
	timer := time.NewTimer(time.Until(original) + 100*time.Millisecond)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-done:
		t.Fatal("worker stopped while work pool was saturated")
	}
	if err = f.db.QueryRow(t.Context(), `SELECT lease_expires_at FROM report_runs WHERE id=$1`, f.run).Scan(&renewed); err != nil {
		t.Fatal(err)
	}
	if !renewed.After(original) {
		t.Errorf("saturated work pool stopped lease renewal: %s -> %s", original, renewed)
	}
	if processNextReportRun(t.Context(), f.db, "report-fixture") {
		t.Error("live owner reclaimed while work pool saturated")
	}
	held.Release()
	close(release)
	<-done
	if status, attempts := f.state(t); !claimed || status != "sent" || attempts != 1 {
		t.Fatalf("saturated pool delivery: claimed=%v status=%s attempts=%d", claimed, status, attempts)
	}
	if acquired := pool.Stat().AcquiredConns(); acquired != 0 {
		t.Fatalf("worker retained pooled connections after completion: %d", acquired)
	}
}
