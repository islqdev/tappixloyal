package httpapi

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

type posterJobTransport func(*http.Request) (*http.Response, error)

func (f posterJobTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func posterJobResponse(r *http.Request, code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: r}
}

type posterJobFixture struct {
	f                        *tenantGuestFixture
	db                       *pgxpool.Pool
	company, connection, job string
	key                      []byte
}

func newPosterJobFixture(t *testing.T) *posterJobFixture {
	t.Helper()
	f := newTenantGuestFixture(t)
	p := &posterJobFixture{f: f, db: f.a.db, company: f.companies[0], key: integrationEncryptionKey("synthetic-poster-job-fixture")}
	encrypted, err := encryptIntegrationSecret(p.key, []byte(`{"accessToken":"synthetic-token"}`))
	if err != nil {
		t.Fatal(err)
	}
	f.row(t, `INSERT INTO integration_connections(company_id,provider,name,status,encrypted_credentials) VALUES($1,'poster','Synthetic','active',$2) RETURNING id`, &p.connection, p.company, encrypted)
	f.row(t, `INSERT INTO integration_jobs(company_id,connection_id,job_type,resource,max_attempts) VALUES($1,$2,'poster_locations','locations',3) RETURNING id`, &p.job, p.company, p.connection)
	t.Setenv("TAPPIX_POS_INTEGRATIONS_ENABLED", "true")
	t.Setenv("POSTER_API_BASE_URL", "https://poster.invalid/api")
	return p
}
func (p *posterJobFixture) state(t *testing.T) (string, int) {
	t.Helper()
	var s string
	var n int
	if err := p.db.QueryRow(t.Context(), `SELECT status,attempts FROM integration_jobs WHERE id=$1`, p.job).Scan(&s, &n); err != nil {
		t.Fatal(err)
	}
	return s, n
}
func TestPosterJobRestrictedAndCrossCompany(t *testing.T) {
	for _, restriction := range []string{"blocked", "deleted", "disabled", "cross-company"} {
		t.Run(restriction, func(t *testing.T) {
			p := newPosterJobFixture(t)
			switch restriction {
			case "blocked":
				p.f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, p.company)
			case "deleted":
				p.f.exec(t, `UPDATE companies SET deleted_at=now() WHERE id=$1`, p.company)
			case "disabled":
				p.f.exec(t, `UPDATE integration_connections SET status='disabled' WHERE id=$1`, p.connection)
			default:
				p.f.exec(t, `UPDATE integration_jobs SET company_id=$2 WHERE id=$1`, p.job, p.f.companies[1])
			}
			calls := 0
			client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				return posterJobResponse(r, 200, `{"response":[]}`), nil
			})}
			_ = processNextPosterJob(t.Context(), p.db, p.key, client)
			if _, attempts := p.state(t); attempts != 0 || calls != 0 {
				t.Fatalf("restricted job claimed: attempts=%d calls=%d", attempts, calls)
			}
		})
	}
}
func TestPosterJobCompanyBlockedDuringFetch(t *testing.T) {
	p := newPosterJobFixture(t)
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		p.f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, p.company)
		return posterJobResponse(r, 200, `{"response":[{"spot_id":"synthetic","spot_name":"Synthetic"}]}`), nil
	})}
	_ = processNextPosterJob(t.Context(), p.db, p.key, client)
	var n int
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM integration_location_mappings WHERE connection_id=$1`, p.connection).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if status, _ := p.state(t); n != 0 || status == "succeeded" {
		t.Fatalf("blocked company written: locations=%d status=%s", n, status)
	}
}
func TestPosterJobAbandonedAndExhausted(t *testing.T) {
	for _, attempts := range []int{1, 3} {
		t.Run(string(rune('0'+attempts)), func(t *testing.T) {
			p := newPosterJobFixture(t)
			p.f.exec(t, `UPDATE integration_jobs SET status='processing',attempts=$2,started_at=now()-interval '1 day' WHERE id=$1`, p.job, attempts)
			calls := 0
			client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				return posterJobResponse(r, 200, `{"response":[]}`), nil
			})}
			if err := processNextPosterJob(t.Context(), p.db, p.key, client); err != nil {
				t.Fatal(err)
			}
			want := "succeeded"
			wantCalls := 1
			wantAttempts := attempts + 1
			if attempts == 3 {
				want = "dead"
				wantCalls = 0
				wantAttempts = 3
			}
			if status, got := p.state(t); status != want || got != wantAttempts || calls != wantCalls {
				t.Fatalf("recovery: status=%s attempts=%d calls=%d", status, got, calls)
			}
		})
	}
}
func TestPosterJobDisabledDoesNotTouchDatabase(t *testing.T) {
	t.Setenv("TAPPIX_POS_INTEGRATIONS_ENABLED", "")
	if err := queuePosterDaily(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if err := processNextPosterJob(t.Context(), nil, nil, nil); err != nil {
		t.Fatal(err)
	}
}
func TestPosterJobRequestHasBudget(t *testing.T) {
	p := newPosterJobFixture(t)
	bounded := false
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		deadline, ok := r.Context().Deadline()
		bounded = ok && time.Until(deadline) <= 2*time.Minute
		return posterJobResponse(r, 200, `{"response":[]}`), nil
	})}
	if err := processNextPosterJob(context.WithoutCancel(t.Context()), p.db, p.key, client); err != nil {
		t.Fatal(err)
	}
	if !bounded {
		t.Fatal("Poster job has no bounded request budget")
	}
}

func TestPosterJobSingleConnectionPoolAndCanonicalImport(t *testing.T) {
	p := newPosterJobFixture(t)
	p.f.exec(t, `UPDATE integration_jobs SET job_type='poster_transactions' WHERE id=$1`, p.job)
	p.f.exec(t, `INSERT INTO integration_location_mappings(company_id,connection_id,branch_id,external_location_id,status) VALUES($1,$2,$3,'spot','mapped')`, p.company, p.connection, p.f.branches[0])
	cfg := p.db.Config()
	cfg.MaxConns = 1
	cfg.MinConns = 0
	cfg.MinIdleConns = 0
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		return posterJobResponse(r, 200, `{"response":[{"transaction_id":"single-pool","spot_id":"spot","date_close":"2026-11-05 10:00:00","sum":"1000","payed_sum":"1000"}]}`), nil
	})}
	if err := processPosterJobWithTiming(t.Context(), pool, p.key, client, posterJobTiming{time.Second, 20 * time.Millisecond, 2 * time.Second}); err != nil {
		t.Fatal(err)
	}
	if status, attempts := p.state(t); status != "succeeded" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
	var n int
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM sales_transactions WHERE company_id=$1 AND external_id='single-pool'`, p.company).Scan(&n); err != nil || n != 1 {
		t.Fatalf("canonical imports=%d err=%v", n, err)
	}
}

func TestPosterJobStaleOwnerCannotImportOrFinish(t *testing.T) {
	p := newPosterJobFixture(t)
	stale, err := claimPosterJob(t.Context(), p.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer stale.close()
	// Close the actual ownership session while retaining the stale worker's
	// work context. Recovery must fence both helper and canonical writes.
	if err := stale.owner.Close(t.Context()); err != nil {
		t.Fatal(err)
	}
	p.f.exec(t, `UPDATE integration_jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1`, p.job)
	if err := recoverPosterJobs(t.Context(), p.db); err != nil {
		t.Fatal(err)
	}
	current, err := claimPosterJob(t.Context(), p.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer current.close()
	oldCtx := context.WithValue(t.Context(), posterJobContextKey{}, stale)
	c := posintegration.Connection{CompanyID: p.company, ID: p.connection, Credentials: map[string]string{"accessToken": "synthetic"}}
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		return posterJobResponse(r, 200, `{"response":[{"spot_id":"stale","spot_name":"Stale"}]}`), nil
	})}
	if _, err := importPosterLocations(oldCtx, p.db, posintegration.NewPosterAdapter(client, "https://poster.invalid/api"), c); !posterGuardError(err) {
		t.Fatalf("stale import guard=%v", err)
	}
	input := posintegration.CanonicalTransaction{CompanyID: p.company, ConnectionID: p.connection, BranchID: p.f.branches[0], CustomerID: p.f.customers[0], Provider: "poster", ExternalID: "stale-financial", Status: "completed", OccurredAt: time.Now(), GrossAmount: 100, NetAmount: 100, CashPaidAmount: 100, Currency: "KZT"}
	oldService, err := posterCanonicalService(oldCtx, p.db)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := oldService.Ingest(oldCtx, input); !posterGuardError(err) {
		t.Fatalf("stale canonical guard=%v", err)
	}
	if err := finishPosterJob(oldCtx, p.db, p.job, errors.New("stale failure")); !posterGuardError(err) {
		t.Fatalf("stale completion guard=%v", err)
	}
	var locations, sales int
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM integration_location_mappings WHERE connection_id=$1`, p.connection).Scan(&locations); err != nil {
		t.Fatal(err)
	}
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM sales_transactions WHERE company_id=$1 AND external_id='stale-financial'`, p.company).Scan(&sales); err != nil {
		t.Fatal(err)
	}
	var token string
	p.f.row(t, `SELECT lease_token FROM integration_jobs WHERE id=$1`, &token, p.job)
	if status, attempts := p.state(t); locations != 0 || sales != 0 || status != "processing" || attempts != 2 || token != current.token {
		t.Fatalf("stale writes locations=%d sales=%d status=%s attempts=%d tokenChanged=%v", locations, sales, status, attempts, token != current.token)
	}
	// The new owner still uses the unchanged service, including its ledger and
	// duplicate checks; a fenced rejection must not poison later valid imports.
	input.ExternalID = "current-financial"
	newCtx := context.WithValue(t.Context(), posterJobContextKey{}, current)
	newService, err := posterCanonicalService(newCtx, p.db)
	if err != nil {
		t.Fatal(err)
	}
	result, err := newService.Ingest(newCtx, input)
	if err != nil {
		t.Fatal(err)
	}
	duplicate, err := newService.Ingest(newCtx, input)
	if err != nil || !duplicate.Duplicate || duplicate.TransactionID != result.TransactionID {
		t.Fatalf("canonical idempotency: %+v err=%v", duplicate, err)
	}
}

func TestPosterJobTransactionBlockedDuringFetch(t *testing.T) {
	p := newPosterJobFixture(t)
	p.f.exec(t, `UPDATE integration_jobs SET job_type='poster_transactions' WHERE id=$1`, p.job)
	p.f.exec(t, `INSERT INTO integration_location_mappings(company_id,connection_id,branch_id,external_location_id,status) VALUES($1,$2,$3,'spot','mapped')`, p.company, p.connection, p.f.branches[0])
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		p.f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, p.company)
		return posterJobResponse(r, 200, `{"response":[{"transaction_id":"blocked-fetch","spot_id":"spot","date_close":"2026-11-05 10:00:00","sum":"1000","payed_sum":"1000"}]}`), nil
	})}
	if err := processNextPosterJob(t.Context(), p.db, p.key, client); err == nil {
		t.Fatal("blocked financial job succeeded")
	}
	var n int
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM sales_transactions WHERE company_id=$1 AND external_id='blocked-fetch'`, p.company).Scan(&n); err != nil || n != 0 {
		t.Fatalf("blocked financial writes=%d err=%v", n, err)
	}
}

func TestPosterJobTimeoutPersistsBoundedAttempts(t *testing.T) {
	p := newPosterJobFixture(t)
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) { <-r.Context().Done(); return nil, r.Context().Err() })}
	for attempt := 1; attempt <= 3; attempt++ {
		if err := processPosterJobWithTiming(t.Context(), p.db, p.key, client, posterJobTiming{time.Second, 20 * time.Millisecond, 100 * time.Millisecond}); err == nil {
			t.Fatal("timed out import succeeded")
		}
		want := "failed"
		if attempt == 3 {
			want = "dead"
		}
		if status, attempts := p.state(t); status != want || attempts != attempt {
			t.Fatalf("timeout status=%s attempts=%d", status, attempts)
		}
		p.f.exec(t, `UPDATE integration_jobs SET available_at=now() WHERE id=$1`, p.job)
	}
	if err := processNextPosterJob(t.Context(), p.db, p.key, client); err != nil {
		t.Fatal(err)
	}
	if _, attempts := p.state(t); attempts != 3 {
		t.Fatalf("exhausted attempts=%d", attempts)
	}
}

func TestPosterJobDailyQueueSkipsRestrictedCompanies(t *testing.T) {
	p := newPosterJobFixture(t)
	p.f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, p.company)
	if err := queuePosterDaily(t.Context(), p.db); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM integration_jobs WHERE company_id=$1 AND job_type='poster_reconciliation'`, p.company).Scan(&n); err != nil || n != 0 {
		t.Fatalf("blocked daily jobs=%d err=%v", n, err)
	}
}

func TestPosterJobLeaseMigrationRoundTrip(t *testing.T) {
	p := newPosterJobFixture(t)
	for _, suffix := range []string{"down", "up"} {
		raw, err := os.ReadFile(filepath.Join("../../migrations", "000060_poster_job_lease."+suffix+".sql"))
		if err != nil {
			t.Fatal(err)
		}
		p.f.exec(t, string(raw))
	}
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		return posterJobResponse(r, 200, `{"response":[]}`), nil
	})}
	if err := processNextPosterJob(t.Context(), p.db, p.key, client); err != nil {
		t.Fatal(err)
	}
	if status, attempts := p.state(t); status != "succeeded" || attempts != 1 {
		t.Fatalf("migration status=%s attempts=%d", status, attempts)
	}
}

func TestPosterJobExpiredSubscriptionCannotImport(t *testing.T) {
	for _, duringFetch := range []bool{false, true} {
		t.Run(fmt.Sprint(duringFetch), func(t *testing.T) {
			p := newPosterJobFixture(t)
			expire := func() {
				p.f.exec(t, `UPDATE subscriptions SET current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, p.company)
			}
			if !duringFetch {
				expire()
			}
			calls := 0
			client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				expire()
				return posterJobResponse(r, 200, `{"response":[{"spot_id":"expired","spot_name":"Expired"}]}`), nil
			})}
			_ = processNextPosterJob(t.Context(), p.db, p.key, client)
			var count int
			if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM integration_location_mappings WHERE connection_id=$1`, p.connection).Scan(&count); err != nil {
				t.Fatal(err)
			}
			if count != 0 || (!duringFetch && calls != 0) {
				t.Fatalf("expired subscription imported=%d calls=%d", count, calls)
			}
		})
	}
}

func TestPosterJobConcurrentClaimsHaveOneOwner(t *testing.T) {
	p := newPosterJobFixture(t)
	type result struct {
		claim *posterJobClaim
		err   error
	}
	const workers = 12
	start := make(chan struct{})
	results := make(chan result, workers)
	for range workers {
		go func() { <-start; r, err := claimPosterJob(t.Context(), p.db, time.Minute); results <- result{r, err} }()
	}
	close(start)
	owners := 0
	for range workers {
		r := <-results
		if r.err != nil && !errors.Is(r.err, pgx.ErrNoRows) {
			t.Error(r.err)
		}
		if r.claim != nil {
			owners++
			defer r.claim.close()
		}
	}
	if _, attempts := p.state(t); owners != 1 || attempts != 1 {
		t.Fatalf("owners=%d attempts=%d", owners, attempts)
	}
}

func TestPosterJobRenewsAndLiveSessionPreventsReclaim(t *testing.T) {
	p := newPosterJobFixture(t)
	entered, release := make(chan struct{}), make(chan struct{})
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		close(entered)
		select {
		case <-release:
			return posterJobResponse(r, 200, `{"response":[]}`), nil
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	})}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- processPosterJobWithTiming(ctx, p.db, p.key, client, posterJobTiming{500 * time.Millisecond, 25 * time.Millisecond, 3 * time.Second})
	}()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("delivery not started")
	}
	var original, renewed time.Time
	if err := p.db.QueryRow(t.Context(), `SELECT lease_expires_at FROM integration_jobs WHERE id=$1`, p.job).Scan(&original); err != nil {
		t.Fatal(err)
	}
	timer := time.NewTimer(time.Until(original) + 100*time.Millisecond)
	defer timer.Stop()
	<-timer.C
	if err := p.db.QueryRow(t.Context(), `SELECT lease_expires_at FROM integration_jobs WHERE id=$1`, p.job).Scan(&renewed); err != nil {
		t.Fatal(err)
	}
	if !renewed.After(original) {
		t.Error("lease did not renew while fetching")
	}
	if err := processNextPosterJob(t.Context(), p.db, p.key, client); err != nil {
		t.Error(err)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if status, attempts := p.state(t); status != "succeeded" || attempts != 1 {
		t.Fatalf("status=%s attempts=%d", status, attempts)
	}
}

func TestPosterJobSessionLossRecoversWithBoundedAttempts(t *testing.T) {
	p := newPosterJobFixture(t)
	for attempt := 1; attempt <= 3; attempt++ {
		r, err := claimPosterJob(t.Context(), p.db, time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		var terminated bool
		if err := p.db.QueryRow(t.Context(), `SELECT pg_terminate_backend($1)`, r.owner.PgConn().PID()).Scan(&terminated); err != nil || !terminated {
			t.Fatalf("terminate owned PG session=%v err=%v", terminated, err)
		}
		r.close()
		p.f.exec(t, `UPDATE integration_jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1`, p.job)
		if err := recoverPosterJobs(t.Context(), p.db); err != nil {
			t.Fatal(err)
		}
		want := "failed"
		if attempt == 3 {
			want = "dead"
		}
		if status, attempts := p.state(t); status != want || attempts != attempt {
			t.Fatalf("crash status=%s attempts=%d", status, attempts)
		}
	}
	if r, err := claimPosterJob(t.Context(), p.db, time.Minute); !errors.Is(err, pgx.ErrNoRows) {
		if r != nil {
			r.close()
		}
		t.Fatalf("fourth claim=%v", err)
	}
}

func TestPosterJobLiveLockProtectsExpiredLease(t *testing.T) {
	p := newPosterJobFixture(t)
	r, err := claimPosterJob(t.Context(), p.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer r.close()
	p.f.exec(t, `UPDATE integration_jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1`, p.job)
	if err := recoverPosterJobs(t.Context(), p.db); err != nil {
		t.Fatal(err)
	}
	if status, attempts := p.state(t); status != "processing" || attempts != 1 {
		t.Fatalf("live delayed owner reclaimed: status=%s attempts=%d", status, attempts)
	}
}
