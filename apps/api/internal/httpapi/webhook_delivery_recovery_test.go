package httpapi

import (
	"bufio"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"time"

	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

type webhookRecoveryTransport func(*http.Request) (*http.Response, error)

func (f webhookRecoveryTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func webhookRecoverySeed(t *testing.T, f *tenantGuestFixture) (delivery, endpoint string, key []byte) {
	t.Helper()
	key = integrationEncryptionKey("webhook-recovery-fixture-only")
	encrypted, err := encryptIntegrationSecret(key, []byte("synthetic-webhook-secret"))
	if err != nil {
		t.Fatal(err)
	}
	// A literal public IP avoids DNS or any real outbound requests. Tests inject
	// only the HTTP transport; production URL validation still runs.
	f.row(t, `INSERT INTO webhook_endpoints(company_id,direction,name,url,encrypted_secret,secret_prefix)
		VALUES($1,'outbound','Recovery fixture','https://8.8.8.8/webhook',$2,'fixture') RETURNING id`, &endpoint, f.companies[0], encrypted)
	f.row(t, `INSERT INTO webhook_deliveries(company_id,endpoint_id,event_type,event_id,direction,payload,max_attempts)
		VALUES($1,$2,'fixture.created','stable-fixture-event','outbound','{"fixture":true}',3) RETURNING id`, &delivery, f.companies[0], endpoint)
	return
}

func TestWebhookDeliveryRecoversAbandonedProcessing(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, _, key := webhookRecoverySeed(t, f)
	// This is a legacy processing row left behind by the pre-lease worker.
	f.exec(t, `UPDATE webhook_deliveries SET status='processing' WHERE id=$1`, delivery)
	calls := 0
	client := &http.Client{Transport: webhookRecoveryTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 204, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}, nil
	})}
	if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
		t.Fatal(err)
	}
	var status string
	f.row(t, `SELECT status FROM webhook_deliveries WHERE id=$1`, &status, delivery)
	if status != "succeeded" || calls != 1 {
		t.Fatalf("abandoned delivery stranded: status=%s calls=%d", status, calls)
	}
}

func TestWebhookDeliveryConcurrentClaimsHaveOneOwner(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, _, _ := webhookRecoverySeed(t, f)
	const workers = 24
	start := make(chan struct{})
	type result struct {
		claim *webhookDeliveryClaim
		err   error
	}
	results := make(chan result, workers)
	for range workers {
		go func() {
			<-start
			claim, err := claimNextWebhook(t.Context(), f.a.db)
			results <- result{claim, err}
		}()
	}
	close(start)
	owners := 0
	for range workers {
		r := <-results
		if r.err != nil {
			t.Fatal(r.err)
		}
		if r.claim != nil {
			owners++
			if r.claim.id != delivery || r.claim.token == "" || r.claim.attempts != 1 {
				t.Fatalf("invalid claim: %+v", r.claim)
			}
		}
	}
	if owners != 1 {
		t.Fatalf("simultaneous owners=%d, want 1", owners)
	}
	var attempts int
	var leased bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT attempts,lease_until>clock_timestamp() AND lease_token IS NOT NULL
		FROM webhook_deliveries WHERE id=$1`, delivery).Scan(&attempts, &leased); err != nil {
		t.Fatal(err)
	}
	if attempts != 1 || !leased {
		t.Fatalf("claim not durably counted/leased: attempts=%d leased=%v", attempts, leased)
	}
}

func TestWebhookDeliveryStaleCompletionIsFenced(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, endpoint, _ := webhookRecoverySeed(t, f)
	old, err := claimNextWebhook(t.Context(), f.a.db)
	if err != nil || old == nil {
		t.Fatalf("first claim: %v", err)
	}
	f.exec(t, `UPDATE webhook_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1`, delivery)
	if err = finishWebhookDelivery(t.Context(), f.a.db, old, 200, ""); !errors.Is(err, errWebhookClaimLost) {
		t.Fatalf("expired claim completed: %v", err)
	}
	current, err := claimNextWebhook(t.Context(), f.a.db)
	if err != nil || current == nil || current.attempts != 2 || current.token == old.token {
		t.Fatalf("reclaim: %+v %v", current, err)
	}
	for _, message := range []string{"", "webhook request failed"} {
		if err = finishWebhookDelivery(t.Context(), f.a.db, old, 503, message); !errors.Is(err, errWebhookClaimLost) {
			t.Fatalf("superseded claim completed: %v", err)
		}
	}
	var untouched bool
	if err = f.a.db.QueryRow(t.Context(), `SELECT failure_count=0 AND last_delivery_at IS NULL AND last_error IS NULL
		FROM webhook_endpoints WHERE id=$1`, endpoint).Scan(&untouched); err != nil || !untouched {
		t.Fatalf("stale claim changed endpoint: untouched=%v err=%v", untouched, err)
	}
	// The claim also remains tenant- and endpoint-scoped if a caller supplies a
	// correct token but the wrong company or endpoint.
	forged := *current
	forged.companyID = f.companies[1]
	if err = finishWebhookDelivery(t.Context(), f.a.db, &forged, 204, ""); !errors.Is(err, errWebhookClaimLost) {
		t.Fatalf("foreign completion accepted: %v", err)
	}
	forged = *current
	forged.endpointID = f.companies[1]
	if err = finishWebhookDelivery(t.Context(), f.a.db, &forged, 204, ""); !errors.Is(err, errWebhookClaimLost) {
		t.Fatalf("wrong endpoint completion accepted: %v", err)
	}
	if err = finishWebhookDelivery(t.Context(), f.a.db, current, 204, ""); err != nil {
		t.Fatal(err)
	}
	if err = finishWebhookDelivery(t.Context(), f.a.db, old, 503, "webhook request failed"); !errors.Is(err, errWebhookClaimLost) {
		t.Fatalf("old worker overwrote new success: %v", err)
	}
	var correct bool
	if err = f.a.db.QueryRow(t.Context(), `SELECT d.status='succeeded' AND d.attempts=2 AND d.response_status=204
		AND d.lease_token IS NULL AND d.lease_until IS NULL AND d.processed_at IS NOT NULL
		AND e.failure_count=0 AND e.last_success_at IS NOT NULL AND e.last_error IS NULL
		FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id WHERE d.id=$1`, delivery).Scan(&correct); err != nil || !correct {
		t.Fatalf("new result corrupted: correct=%v err=%v", correct, err)
	}
}

func TestWebhookDeliveryFailureThenSuccessKeepsIdentity(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, endpoint, key := webhookRecoverySeed(t, f)
	calls := 0
	client := &http.Client{Transport: webhookRecoveryTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("X-Tappix-Event-ID") != "stable-fixture-event" || r.Header.Get("Idempotency-Key") != delivery {
			t.Error("retry identity changed")
		}
		payload, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		mac := hmac.New(sha256.New, []byte("synthetic-webhook-secret"))
		mac.Write([]byte(r.Header.Get("X-Tappix-Timestamp") + "."))
		mac.Write(payload)
		if r.Header.Get("X-Tappix-Signature") != "sha256="+hex.EncodeToString(mac.Sum(nil)) {
			t.Error("invalid webhook signature")
		}
		code := 503
		if calls > 1 {
			code = 204
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader("credential=synthetic-do-not-store")), Header: make(http.Header)}, nil
	})}
	if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
		t.Fatal(err)
	}
	var correct bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT d.status='failed' AND d.attempts=1 AND d.response_status=503
		AND d.next_attempt_at>clock_timestamp() AND d.processed_at IS NULL AND d.lease_token IS NULL
		AND d.response_body IS NULL AND d.last_error='webhook endpoint returned HTTP 503'
		AND e.failure_count=1 AND e.last_error=d.last_error
		FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id WHERE d.id=$1`, delivery).Scan(&correct); err != nil || !correct {
		t.Fatalf("incorrect failure/backoff: correct=%v err=%v", correct, err)
	}
	// A poll during backoff does not consume another attempt or send again.
	if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil || calls != 1 {
		t.Fatalf("backoff ignored: calls=%d err=%v", calls, err)
	}
	f.exec(t, `UPDATE webhook_deliveries SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=$1`, delivery)
	if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
		t.Fatal(err)
	}
	if err := f.a.db.QueryRow(t.Context(), `SELECT d.status='succeeded' AND d.attempts=2 AND d.response_body IS NULL
		AND d.last_error IS NULL AND e.failure_count=0 AND e.last_success_at IS NOT NULL AND e.last_error IS NULL
		FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id WHERE d.id=$1 AND e.id=$2`, delivery, endpoint).Scan(&correct); err != nil || !correct || calls != 2 {
		t.Fatalf("incorrect retry success: correct=%v calls=%d err=%v", correct, calls, err)
	}
}

func TestWebhookDeliveryFailuresStopAtMaxAttempts(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, _, key := webhookRecoverySeed(t, f)
	calls := 0
	client := &http.Client{Transport: webhookRecoveryTransport(func(*http.Request) (*http.Response, error) {
		calls++
		return nil, errors.New("synthetic credential=must-never-be-stored")
	})}
	for attempt := 1; attempt <= 3; attempt++ {
		f.exec(t, `UPDATE webhook_deliveries SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=$1`, delivery)
		if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
			t.Fatal(err)
		}
	}
	if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
		t.Fatal(err)
	}
	var correct bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT d.status='dead' AND d.attempts=3 AND d.last_error='webhook request failed'
		AND d.processed_at IS NOT NULL AND d.lease_token IS NULL AND d.lease_until IS NULL AND e.failure_count=3
		FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id WHERE d.id=$1`, delivery).Scan(&correct); err != nil || !correct || calls != 3 {
		t.Fatalf("attempts not bounded: correct=%v calls=%d err=%v", correct, calls, err)
	}
}

func TestWebhookDeliveryClaimRespectsTenantAndEndpoint(t *testing.T) {
	f := newTenantGuestFixture(t)
	for _, mode := range []string{"foreign company", "deleted", "paused", "inbound endpoint", "inbound delivery"} {
		t.Run(mode, func(t *testing.T) {
			delivery, endpoint, _ := webhookRecoverySeed(t, f)
			switch mode {
			case "foreign company":
				f.exec(t, `UPDATE webhook_deliveries SET company_id=$2 WHERE id=$1`, delivery, f.companies[1])
			case "deleted":
				f.exec(t, `UPDATE webhook_endpoints SET deleted_at=now() WHERE id=$1`, endpoint)
			case "paused":
				f.exec(t, `UPDATE webhook_endpoints SET status='paused' WHERE id=$1`, endpoint)
			case "inbound endpoint":
				f.exec(t, `UPDATE webhook_endpoints SET direction='inbound',url=NULL,inbound_key=id::text WHERE id=$1`, endpoint)
			case "inbound delivery":
				f.exec(t, `UPDATE webhook_deliveries SET direction='inbound' WHERE id=$1`, delivery)
			}
			claim, err := claimNextWebhook(t.Context(), f.a.db)
			if err != nil || claim != nil {
				t.Fatalf("ineligible delivery claimed: %+v %v", claim, err)
			}
			var unchanged bool
			if err = f.a.db.QueryRow(t.Context(), `SELECT status='pending' AND attempts=0 FROM webhook_deliveries WHERE id=$1`, delivery).Scan(&unchanged); err != nil || !unchanged {
				t.Fatalf("ineligible row changed: %v %v", unchanged, err)
			}
			f.exec(t, `DELETE FROM webhook_endpoints WHERE id=$1`, endpoint)
		})
	}
}

func TestWebhookDeliveryRejectsUnsafeURLsWithoutLeakingCredentials(t *testing.T) {
	f := newTenantGuestFixture(t)
	for _, target := range []string{"https://user:synthetic-password@8.8.8.8/hook", "http://8.8.8.8/hook", "https://127.0.0.1/hook", "https://169.254.169.254/metadata", "https://[::1]/hook", "https://%invalid?token=synthetic-secret"} {
		t.Run(target, func(t *testing.T) {
			delivery, endpoint, key := webhookRecoverySeed(t, f)
			f.exec(t, `UPDATE webhook_endpoints SET url=$2 WHERE id=$1`, endpoint, target)
			client := &http.Client{Transport: webhookRecoveryTransport(func(*http.Request) (*http.Response, error) {
				t.Error("unsafe URL reached transport")
				return nil, errors.New("unexpected request")
			})}
			if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
				t.Fatal(err)
			}
			var message string
			f.row(t, `SELECT last_error FROM webhook_deliveries WHERE id=$1`, &message, delivery)
			if message != "webhook URL rejected" {
				t.Fatalf("unsafe diagnostic: %q", message)
			}
			f.exec(t, `DELETE FROM webhook_endpoints WHERE id=$1`, endpoint)
		})
	}
}

// This helper is a separate OS process, killed by its parent while an HTTP
// attempt is in flight. It must never connect to the developer/QA database.
func TestWebhookDeliveryCrashChild(t *testing.T) {
	if os.Getenv("WEBHOOK_CRASH_CHILD") != "1" {
		t.Skip("subprocess helper")
	}
	cfg, err := pgxpool.ParseConfig(os.Getenv("WEBHOOK_CRASH_DSN"))
	schema := os.Getenv("WEBHOOK_CRASH_SCHEMA")
	if err != nil || cfg.ConnConfig.Database != "tenant_isolation_test" || !regexp.MustCompile(`^tenant_guest_[0-9]+$`).MatchString(schema) {
		t.Fatal("refusing non-disposable crash fixture")
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	client := &http.Client{Transport: webhookRecoveryTransport(func(r *http.Request) (*http.Response, error) {
		fmt.Fprintln(os.Stdout, "webhook-claim-ready")
		<-r.Context().Done()
		return nil, r.Context().Err()
	})}
	if err := deliverNextWebhook(t.Context(), db, integrationEncryptionKey("webhook-recovery-fixture-only"), client); err != nil {
		t.Fatal(err)
	}
	t.Fatal("crash helper returned without being killed")
}

func TestWebhookDeliveryProcessDeathConsumesAttemptsAndRecovers(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, endpoint, _ := webhookRecoverySeed(t, f)
	f.exec(t, `UPDATE webhook_deliveries SET max_attempts=2 WHERE id=$1`, delivery)
	var schema string
	f.row(t, `SELECT current_schema()`, &schema)
	for attempt := 1; attempt <= 2; attempt++ {
		cmd := exec.Command(os.Args[0], "-test.run=^TestWebhookDeliveryCrashChild$", "-test.timeout=15s")
		cmd.Env = append(os.Environ(), "WEBHOOK_CRASH_CHILD=1", "WEBHOOK_CRASH_DSN="+os.Getenv("TENANT_GUEST_TEST_DATABASE_URL"), "WEBHOOK_CRASH_SCHEMA="+schema)
		cmd.Stderr = os.Stderr
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err = cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill() })
		ready := make(chan bool, 1)
		go func() {
			scanner := bufio.NewScanner(stdout)
			for scanner.Scan() {
				if scanner.Text() == "webhook-claim-ready" {
					ready <- true
					return
				}
			}
			ready <- false
		}()
		select {
		case ok := <-ready:
			if !ok {
				_ = cmd.Wait()
				t.Fatal("child exited before HTTP attempt")
			}
		case <-time.After(10 * time.Second):
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			t.Fatal("child did not reach HTTP attempt")
		}
		// A second worker cannot own the row while the child is alive.
		if claim, err := claimNextWebhook(t.Context(), f.a.db); err != nil || claim != nil {
			t.Fatalf("duplicate active owner: %+v %v", claim, err)
		}
		if err = cmd.Process.Kill(); err != nil {
			t.Fatal(err)
		}
		if err = cmd.Wait(); err == nil {
			t.Fatal("child was not terminated")
		}
		var correct bool
		if err = f.a.db.QueryRow(t.Context(), `SELECT status='processing' AND attempts=$2 AND lease_token IS NOT NULL
			AND lease_until>clock_timestamp() FROM webhook_deliveries WHERE id=$1`, delivery, attempt).Scan(&correct); err != nil || !correct {
			t.Fatalf("killed claim was not committed: correct=%v err=%v", correct, err)
		}
		// Move only this disposable row's lease into the past; no wall-clock wait
		// or exception masquerading as a crash. The process really died above.
		f.exec(t, `UPDATE webhook_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1`, delivery)
	}
	// Exhaustion is reclaimed even if an operator pauses the endpoint.
	f.exec(t, `UPDATE webhook_endpoints SET status='paused' WHERE id=$1`, endpoint)
	if claim, err := claimNextWebhook(t.Context(), f.a.db); err != nil || claim != nil {
		t.Fatalf("exhausted crashed delivery claimed: %+v %v", claim, err)
	}
	var terminal bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT status='dead' AND attempts=2 AND processed_at IS NOT NULL
		AND lease_token IS NULL AND lease_until IS NULL FROM webhook_deliveries WHERE id=$1`, delivery).Scan(&terminal); err != nil || !terminal {
		t.Fatalf("crash retry budget not enforced: terminal=%v err=%v", terminal, err)
	}
}

func TestWebhookDeliveryBoundsTotalJobDuration(t *testing.T) {
	if webhookLeaseDuration <= webhookJobTimeout+webhookFinishTimeout {
		t.Fatal("lease must exceed total job budget")
	}
	f := newTenantGuestFixture(t)
	delivery, _, key := webhookRecoverySeed(t, f)
	client := &http.Client{Transport: webhookRecoveryTransport(func(r *http.Request) (*http.Response, error) {
		deadline, ok := r.Context().Deadline()
		if !ok || time.Until(deadline) > webhookJobTimeout {
			t.Error("HTTP request has no bounded job deadline")
		}
		<-r.Context().Done()
		return nil, r.Context().Err()
	})}
	started := time.Now()
	if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(started); elapsed > webhookJobTimeout+webhookFinishTimeout+time.Second {
		t.Fatalf("job exceeded total budget: %v", elapsed)
	}
	var correct bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT status='failed' AND attempts=1 AND lease_token IS NULL
		AND last_error='webhook request failed' FROM webhook_deliveries WHERE id=$1`, delivery).Scan(&correct); err != nil || !correct {
		t.Fatalf("timed out job not finalized: correct=%v err=%v", correct, err)
	}
}

func TestWebhookDeliveryCompletionIsAtomicWithEndpoint(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, _, _ := webhookRecoverySeed(t, f)
	claim, err := claimNextWebhook(t.Context(), f.a.db)
	if err != nil || claim == nil {
		t.Fatalf("claim: %v", err)
	}
	// Force a real SQL failure in the endpoint update after the delivery CTE.
	f.exec(t, `ALTER TABLE webhook_endpoints ADD CONSTRAINT fixture_reject_completion CHECK(last_delivery_at IS NULL)`)
	if err = finishWebhookDelivery(t.Context(), f.a.db, claim, 204, ""); err == nil {
		t.Fatal("endpoint failure was ignored")
	}
	var stillOwned bool
	if err = f.a.db.QueryRow(t.Context(), `SELECT status='processing' AND attempts=1 AND lease_token=$2::uuid
		AND processed_at IS NULL FROM webhook_deliveries WHERE id=$1`, delivery, claim.token).Scan(&stillOwned); err != nil || !stillOwned {
		t.Fatalf("delivery committed without endpoint: owned=%v err=%v", stillOwned, err)
	}
	f.exec(t, `ALTER TABLE webhook_endpoints DROP CONSTRAINT fixture_reject_completion`)
	if err = finishWebhookDelivery(t.Context(), f.a.db, claim, 204, ""); err != nil {
		t.Fatal(err)
	}
}

func TestWebhookDeliveryLeaseMigrationCountsLegacyClaims(t *testing.T) {
	f := newTenantGuestFixture(t)
	delivery, _, _ := webhookRecoverySeed(t, f)
	inbound, _, _ := webhookRecoverySeed(t, f)
	down, err := os.ReadFile("../../migrations/000058_webhook_delivery_lease.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	up, err := os.ReadFile("../../migrations/000058_webhook_delivery_lease.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	f.exec(t, string(down))
	f.exec(t, `UPDATE webhook_deliveries SET status='processing',attempts=1 WHERE id=$1`, delivery)
	f.exec(t, `UPDATE webhook_deliveries SET status='processing',direction='inbound',attempts=1 WHERE id=$1`, inbound)
	f.exec(t, string(up))
	var correct bool
	if err = f.a.db.QueryRow(t.Context(), `SELECT attempts=2 AND lease_until<=clock_timestamp() AND lease_token IS NULL
		FROM webhook_deliveries WHERE id=$1`, delivery).Scan(&correct); err != nil || !correct {
		t.Fatalf("legacy in-flight attempt not counted: correct=%v err=%v", correct, err)
	}
	if err = f.a.db.QueryRow(t.Context(), `SELECT attempts=1 AND lease_until IS NULL
		FROM webhook_deliveries WHERE id=$1`, inbound).Scan(&correct); err != nil || !correct {
		t.Fatalf("migration changed inbound delivery: correct=%v err=%v", correct, err)
	}
	claim, err := claimNextWebhook(t.Context(), f.a.db)
	if err != nil || claim == nil || claim.id != delivery || claim.attempts != 3 {
		t.Fatalf("legacy claim not reclaimed within budget: %+v %v", claim, err)
	}
	f.exec(t, `UPDATE webhook_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1`, delivery)
	if claim, err = claimNextWebhook(t.Context(), f.a.db); err != nil || claim != nil {
		t.Fatalf("legacy claim exceeded budget: %+v %v", claim, err)
	}
	var status string
	f.row(t, `SELECT status FROM webhook_deliveries WHERE id=$1`, &status, delivery)
	if status != "dead" {
		t.Fatalf("exhausted migrated claim: %s", status)
	}
}

func TestWebhookDeliveryInactiveCompanyDoesNotSendQueuedPayload(t *testing.T) {
	for _, companyState := range []string{"blocked", "archived", "deleted"} {
		for _, deliveryState := range []string{"pending", "processing"} {
			t.Run(companyState+"/"+deliveryState, func(t *testing.T) {
				f := newTenantGuestFixture(t)
				delivery, _, key := webhookRecoverySeed(t, f)
				attempts := 0
				if deliveryState == "processing" {
					claim, err := claimNextWebhook(t.Context(), f.a.db)
					if err != nil || claim == nil {
						t.Fatalf("initial claim: %v", err)
					}
					attempts = 1
					f.exec(t, `UPDATE webhook_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1`, delivery)
				}
				if companyState == "deleted" {
					f.exec(t, `UPDATE companies SET deleted_at=now() WHERE id=$1`, f.companies[0])
				} else {
					f.exec(t, `UPDATE companies SET status=$2 WHERE id=$1`, f.companies[0], companyState)
				}
				calls := 0
				client := &http.Client{Transport: webhookRecoveryTransport(func(*http.Request) (*http.Response, error) {
					calls++
					return nil, errors.New("inactive company payload must not be sent")
				})}
				if err := deliverNextWebhook(t.Context(), f.a.db, key, client); err != nil {
					t.Fatal(err)
				}
				var unchanged bool
				if err := f.a.db.QueryRow(t.Context(), `SELECT status=$2 AND attempts=$3 FROM webhook_deliveries WHERE id=$1`, delivery, deliveryState, attempts).Scan(&unchanged); err != nil {
					t.Fatal(err)
				}
				if calls != 0 || !unchanged {
					t.Fatalf("inactive company delivery escaped: calls=%d unchanged=%v", calls, unchanged)
				}
			})
		}
	}
}
