package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

const resetMailTestPrefix = "password-reset-mail:v1:"

func resetQueueFixture(t *testing.T) (*api, string) {
	t.Helper()
	a, user, _ := authFixture(t)
	old := a.redis
	options := *old.Options()
	options.DB = 15
	a.redis = redis.NewClient(&options)
	t.Cleanup(func() {
		ctx := context.Background()
		for _, pattern := range []string{resetMailTestPrefix + "*", "password-reset:*"} {
			keys := a.redis.Scan(ctx, 0, pattern, 100).Iterator()
			for keys.Next(ctx) {
				a.redis.Del(ctx, keys.Val())
			}
		}
		a.redis.Close()
		a.redis = old
	})
	if _, err := a.db.Exec(t.Context(), "UPDATE users SET email='known@example.test' WHERE id=$1", user); err != nil {
		t.Fatal(err)
	}
	return a, user
}

func TestForgotPasswordDoesNotWaitForSMTPAndQueuesBothAddresses(t *testing.T) {
	a, _ := resetQueueFixture(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", port)
	entered := make(chan struct{})
	release := make(chan struct{})
	releaseSMTP := sync.OnceFunc(func() { close(release) })
	defer releaseSMTP()
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		close(entered)
		<-release
	}()
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- authCall(a.forgotPassword, forgotPasswordInput{"  KNOWN@example.test  "}) }()
	var known *httptest.ResponseRecorder
	select {
	case known = <-done:
	case <-entered:
		listener.Close()
		releaseSMTP()
		// Cancel the SMTP wait without leaving the handler behind.
		select {
		case known = <-done:
		case <-time.After(11 * time.Second):
			t.Fatal("handler did not finish")
		}
		t.Fatal("HTTP forgot-password handler contacted SMTP")
	case <-time.After(2 * time.Second):
		t.Fatal("queue admission stalled")
	}
	unknown := authCall(a.forgotPassword, forgotPasswordInput{"unknown@example.test"})
	if known.Code != 200 || known.Body.String() != unknown.Body.String() {
		t.Fatal("account-dependent response")
	}
	ids, err := a.redis.ZRange(t.Context(), resetMailTestPrefix+"due", 0, -1).Result()
	if err != nil || len(ids) != 2 {
		t.Fatal("known and unknown addresses did not take the same queue path")
	}
	for _, id := range ids {
		payload, err := a.redis.HGet(t.Context(), resetMailTestPrefix+"job:"+id, "payload").Result()
		if err != nil || strings.Contains(payload, "example.test") {
			t.Fatal("queue payload is missing or exposes email")
		}
	}
}

func TestForgotPasswordAdmissionDoesNotQueryAccounts(t *testing.T) {
	a, _ := resetQueueFixture(t)
	// A handler that touches the account store panics here. Queue admission
	// must be identical even when the database is unavailable.
	a.db = nil
	defer func() {
		if recover() != nil {
			t.Error("queue admission queried account database")
		}
	}()
	for _, email := range []string{"known@example.test", "unknown@example.test", strings.Repeat("&", 64) + "@" + strings.Repeat("a", 60) + ".example.test"} {
		if w := authCall(a.forgotPassword, forgotPasswordInput{email}); w.Code != 200 {
			t.Fatalf("admission: %d", w.Code)
		}
	}
	if a.redis.ZCard(t.Context(), resetMailTestPrefix+"due").Val() != 3 {
		t.Fatal("requests were not queued")
	}
}

func makeResetMailDue(t *testing.T, a *api, id string) {
	t.Helper()
	if err := a.redis.ZAdd(t.Context(), resetMailKeys[0], redis.Z{Score: 0, Member: id}).Err(); err != nil {
		t.Fatal(err)
	}
}

func queueResetForTest(t *testing.T, a *api, email string) string {
	t.Helper()
	if w := authCall(a.forgotPassword, forgotPasswordInput{email}); w.Code != 200 {
		t.Fatalf("enqueue status: %d", w.Code)
	}
	ids, err := a.redis.ZRange(t.Context(), resetMailKeys[0], 0, -1).Result()
	if err != nil || len(ids) != 1 {
		t.Fatal("expected exactly one queued job")
	}
	return ids[0]
}

func TestPasswordResetQueueSanitizationCapacityExpiryAndOutage(t *testing.T) {
	a, _ := resetQueueFixture(t)
	for _, address := range []string{"bad", "a@example.test\r\nBcc: victim@example.test", "Name <a@example.test>", strings.Repeat("a", 255) + "@example.test"} {
		if authCall(a.forgotPassword, forgotPasswordInput{address}).Code != 422 {
			t.Fatal("invalid address was queued")
		}
	}
	for range resetMailCapacity {
		if err := a.queuePasswordReset(t.Context(), "unknown@example.test"); err != nil {
			t.Fatal("could not fill queue to capacity")
		}
	}
	known := authCall(a.forgotPassword, forgotPasswordInput{"known@example.test"})
	unknown := authCall(a.forgotPassword, forgotPasswordInput{"unknown@example.test"})
	if known.Code != 503 || known.Body.String() != unknown.Body.String() {
		t.Fatal("queue saturation response depends on account")
	}
	if a.redis.ZCard(t.Context(), resetMailKeys[0]).Val() != resetMailCapacity {
		t.Fatal("queue capacity exceeded")
	}
	ids, err := a.redis.ZRange(t.Context(), resetMailKeys[0], 0, 0).Result()
	if err != nil || len(ids) != 1 {
		t.Fatal("missing queued job")
	}
	if ttl := a.redis.TTL(t.Context(), resetMailPrefix+"job:"+ids[0]).Val(); ttl <= 0 || ttl > 10*time.Minute {
		t.Fatal("job TTL is unbounded")
	}
	if err := a.redis.ZAdd(t.Context(), resetMailKeys[1], redis.Z{Member: ids[0], Score: 0}).Err(); err != nil {
		t.Fatal(err)
	}
	if authCall(a.forgotPassword, forgotPasswordInput{"known@example.test"}).Code != 200 {
		t.Fatal("expired job did not free capacity")
	}
	working := a.redis
	a.redis = redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1, DialTimeout: 20 * time.Millisecond})
	defer func() { a.redis.Close(); a.redis = working }()
	known = authCall(a.forgotPassword, forgotPasswordInput{"known@example.test"})
	unknown = authCall(a.forgotPassword, forgotPasswordInput{"unknown@example.test"})
	if known.Code != 503 || known.Body.String() != unknown.Body.String() {
		t.Fatal("Redis outage response depends on account")
	}
}

func TestPasswordResetWorkerNormalizesEncryptsAndSkipsInactiveAccounts(t *testing.T) {
	for _, change := range []string{"active", "UPDATE users SET status='disabled'", "UPDATE users SET deleted_at=now()", "DELETE FROM users"} {
		t.Run(change, func(t *testing.T) {
			a, user := resetQueueFixture(t)
			id := queueResetForTest(t, a, "  KNOWN@example.test  ")
			ciphertext, err := a.redis.HGet(t.Context(), resetMailPrefix+"job:"+id, "payload").Bytes()
			if err != nil || len(ciphertext) != resetMailPayloadSize+28 || strings.Contains(string(ciphertext), "known@example.test") {
				t.Fatal("payload is not fixed-size encrypted data")
			}
			if change != "active" {
				if _, err := a.db.Exec(t.Context(), change); err != nil {
					t.Fatal(err)
				}
			}
			sends := 0
			worker := &passwordResetMailer{api: a, send: func(ctx context.Context, to, subject, body string) error {
				sends++
				if to != "known@example.test" {
					t.Error("address was not normalized")
				}
				_, token, _ := strings.Cut(body, "/login?reset=")
				if tokenHash(strings.TrimSpace(token)) != id {
					t.Error("retry credential does not match job")
				}
				return nil
			}}
			if processed, err := worker.processNext(t.Context()); !processed || err != nil {
				t.Fatal("worker failed")
			}
			if change == "active" {
				if sends != 1 || a.redis.Get(t.Context(), "password-reset:"+id).Val() != resetCredentialJSONForTest(t, a, user) {
					t.Fatal("active account did not receive a usable credential")
				}
				if ttl := a.redis.TTL(t.Context(), "password-reset:"+id).Val(); ttl <= 0 || ttl > 30*time.Minute {
					t.Fatal("reset credential TTL is unbounded")
				}
			} else if sends != 0 || a.redis.Exists(t.Context(), "password-reset:"+id).Val() != 0 {
				t.Fatal("inactive account received a credential")
			}
			if a.redis.ZCard(t.Context(), resetMailKeys[0]).Val() != 0 || a.redis.Exists(t.Context(), resetMailPrefix+"job:"+id).Val() != 0 {
				t.Fatal("completed job was retained")
			}
		})
	}
}

func TestPasswordResetWorkerRetriesAreBoundedAndKeepOneCredential(t *testing.T) {
	a, _ := resetQueueFixture(t)
	id := queueResetForTest(t, a, "known@example.test")
	deadline := a.redis.ZScore(t.Context(), resetMailKeys[1], id).Val()
	sends := 0
	var firstBody string
	worker := &passwordResetMailer{api: a, send: func(ctx context.Context, to, subject, body string) error {
		sends++
		if firstBody == "" {
			firstBody = body
		} else if body != firstBody {
			t.Error("retry minted a different reset credential")
		}
		return errors.New("provider rejected private-address and private-token")
	}}
	for attempt := 1; attempt <= 3; attempt++ {
		processed, err := worker.processNext(t.Context())
		if !processed || err == nil || strings.Contains(err.Error(), "private-") {
			t.Fatal("delivery failure was not safely handled")
		}
		if attempt < 3 {
			if a.redis.ZScore(t.Context(), resetMailKeys[1], id).Val() != deadline {
				t.Fatal("retry extended job lifetime")
			}
			minimum := 25 * time.Second
			if attempt == 2 {
				minimum = 115 * time.Second
			}
			if a.redis.ZScore(t.Context(), resetMailKeys[0], id).Val() < float64(time.Now().Add(minimum).UnixMilli()) {
				t.Fatal("retry backoff missing")
			}
			makeResetMailDue(t, a, id)
		}
	}
	if processed, err := worker.processNext(t.Context()); processed || err != nil {
		t.Fatal("attempt cap exceeded")
	}
	if sends != 3 || a.redis.Exists(t.Context(), "password-reset:"+id, resetMailPrefix+"job:"+id).Val() != 0 {
		t.Fatal("terminal failure retained credential/job")
	}
}

func TestPasswordResetWorkerRestartRecoveryAndLeaseFencing(t *testing.T) {
	a, _ := resetQueueFixture(t)
	id := queueResetForTest(t, a, "known@example.test")
	sends := 0
	send := func(context.Context, string, string, string) error { sends++; return nil }
	first := &passwordResetMailer{api: a, send: send}
	oldClaim, err := first.claim(t.Context())
	if err != nil || oldClaim == nil {
		t.Fatal("first claim failed")
	}
	restarted := &passwordResetMailer{api: a, send: send}
	if claim, err := restarted.claim(t.Context()); err != nil || claim != nil {
		t.Fatal("live lease was stolen")
	}
	makeResetMailDue(t, a, id)
	newClaim, err := restarted.claim(t.Context())
	if err != nil || newClaim == nil || newClaim.lease == oldClaim.lease {
		t.Fatal("abandoned lease was not recovered")
	}
	if outcome, err := first.deliver(t.Context(), oldClaim); err != nil || outcome != "discard" || sends != 0 {
		t.Fatal("stale worker sent mail")
	}
	if err := first.finish(t.Context(), oldClaim, "sent"); err == nil {
		t.Fatal("stale worker acknowledged another lease")
	}
	if outcome, err := restarted.deliver(t.Context(), newClaim); err != nil || outcome != "sent" {
		t.Fatal("recovered delivery failed")
	}
	if err := restarted.finish(t.Context(), newClaim, "sent"); err != nil {
		t.Fatal(err)
	}
	if sends != 1 || a.redis.ZCard(t.Context(), resetMailKeys[0]).Val() != 0 {
		t.Fatal("recovery duplicated live claim")
	}
}

func TestPasswordResetWorkerCrashAfterSMTPDoesNotRemintConsumedToken(t *testing.T) {
	for _, consumed := range []bool{false, true} {
		t.Run(map[bool]string{false: "retry-same-token", true: "consumed-token"}[consumed], func(t *testing.T) {
			a, _ := resetQueueFixture(t)
			id := queueResetForTest(t, a, "known@example.test")
			sends := 0
			var token string
			send := func(ctx context.Context, to, subject, body string) error {
				sends++
				_, current, _ := strings.Cut(body, "/login?reset=")
				current = strings.TrimSpace(current)
				if token != "" && current != token {
					t.Error("restart reminted token")
				}
				token = current
				return nil
			}
			worker := &passwordResetMailer{api: a, send: send}
			claim, err := worker.claim(t.Context())
			if err != nil || claim == nil {
				t.Fatal("claim failed")
			}
			if outcome, err := worker.deliver(t.Context(), claim); err != nil || outcome != "sent" {
				t.Fatal("SMTP attempt failed")
			}
			// Simulate a process exit after SMTP accepted DATA but before ack.
			if consumed {
				if authCall(a.resetPassword, resetPasswordInput{token, "replacement-password"}).Code != 200 {
					t.Fatal("delivered token could not reset password")
				}
			}
			makeResetMailDue(t, a, id)
			restarted := &passwordResetMailer{api: a, send: send}
			if processed, err := restarted.processNext(t.Context()); !processed || err != nil {
				t.Fatal("restart recovery failed")
			}
			if consumed && (sends != 1 || a.redis.Exists(t.Context(), "password-reset:"+id).Val() != 0) {
				t.Fatal("recovery revived a consumed credential")
			}
			if !consumed && sends != 2 {
				t.Fatal("unacknowledged delivery was not retried")
			}
		})
	}
}

func TestPasswordResetWorkerExpiredAndTamperedJobsAreDiscarded(t *testing.T) {
	for _, failure := range []string{"expired", "tampered", "attempts-exhausted"} {
		t.Run(failure, func(t *testing.T) {
			a, _ := resetQueueFixture(t)
			id := queueResetForTest(t, a, "known@example.test")
			switch failure {
			case "expired":
				if err := a.redis.ZAdd(t.Context(), resetMailKeys[1], redis.Z{Score: 0, Member: id}).Err(); err != nil {
					t.Fatal(err)
				}
			case "tampered":
				if err := a.redis.HSet(t.Context(), resetMailPrefix+"job:"+id, "payload", "corrupt").Err(); err != nil {
					t.Fatal(err)
				}
			case "attempts-exhausted":
				if err := a.redis.HSet(t.Context(), resetMailPrefix+"job:"+id, "attempts", 3).Err(); err != nil {
					t.Fatal(err)
				}
			}
			worker := &passwordResetMailer{api: a, send: func(context.Context, string, string, string) error { t.Error("discarded job sent mail"); return nil }}
			worker.processNext(t.Context())
			if a.redis.ZCard(t.Context(), resetMailKeys[0]).Val() != 0 || a.redis.Exists(t.Context(), resetMailPrefix+"job:"+id, "password-reset:"+id).Val() != 0 {
				t.Fatal("unusable job/credential retained")
			}
		})
	}
}

func TestPasswordResetWorkerDatabaseFailureRetriesWithoutMail(t *testing.T) {
	a, _ := resetQueueFixture(t)
	id := queueResetForTest(t, a, "known@example.test")
	working := a.db
	unavailable, err := pgxpool.NewWithConfig(t.Context(), working.Config())
	if err != nil {
		t.Fatal(err)
	}
	unavailable.Close()
	a.db = unavailable
	sends := 0
	worker := &passwordResetMailer{api: a, send: func(context.Context, string, string, string) error { sends++; return nil }}
	processed, err := worker.processNext(t.Context())
	a.db = working
	if !processed || err == nil || sends != 0 {
		t.Fatal("DB failure sent mail or lost job")
	}
	makeResetMailDue(t, a, id)
	if processed, err := worker.processNext(t.Context()); !processed || err != nil || sends != 1 {
		t.Fatal("DB recovery did not resume job")
	}
}

func TestPasswordResetWorkerConcurrentClaimsDeliverOnce(t *testing.T) {
	a, user := resetQueueFixture(t)
	id := queueResetForTest(t, a, "known@example.test")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	start := make(chan struct{})
	release := make(chan struct{})
	releaseSMTP := sync.OnceFunc(func() { close(release) })
	var sends atomic.Int32
	type result struct {
		processed bool
		err       error
	}
	const workers = 20
	results := make(chan result, workers)
	var group sync.WaitGroup
	defer func() { cancel(); releaseSMTP(); group.Wait() }()
	for range workers {
		group.Go(func() {
			<-start
			worker := &passwordResetMailer{api: a, send: func(ctx context.Context, _, _, _ string) error {
				sends.Add(1)
				select {
				case <-release:
					return nil
				case <-ctx.Done():
					return ctx.Err()
				}
			}}
			processed, err := worker.processNext(ctx)
			results <- result{processed, err}
		})
	}
	close(start)
	// Keep the winning delivery in flight until all competing claims finish.
	for range workers - 1 {
		select {
		case result := <-results:
			if result.processed || result.err != nil {
				t.Fatal("competing worker claimed a leased job")
			}
		case <-ctx.Done():
			t.Fatal("competing claims did not finish")
		}
	}
	releaseSMTP()
	select {
	case result := <-results:
		if !result.processed || result.err != nil {
			t.Fatal("winning worker did not complete")
		}
	case <-ctx.Done():
		t.Fatal("winning delivery did not finish")
	}
	if sends.Load() != 1 || a.redis.Get(t.Context(), "password-reset:"+id).Val() != resetCredentialJSONForTest(t, a, user) {
		t.Fatal("concurrent workers did not issue exactly one usable credential")
	}
	if a.redis.ZCard(t.Context(), resetMailKeys[0]).Val() != 0 || a.redis.Exists(t.Context(), resetMailPrefix+"job:"+id).Val() != 0 {
		t.Fatal("acknowledged job was retained")
	}
}

func TestPasswordResetWorkerShutdownHungSMTPRecoversLease(t *testing.T) {
	a, user := resetQueueFixture(t)
	id := queueResetForTest(t, a, "known@example.test")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", port)
	t.Setenv("SMTP_TLS", "false")
	accepted := make(chan net.Conn, 1)
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			accepted <- conn
		}
	}()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); StartPasswordResetWorker(ctx, a.db, a.redis, string(a.jwtSecret)) }()
	defer func() { cancel(); <-done }()
	select {
	case conn := <-accepted:
		defer conn.Close()
	case <-time.After(3 * time.Second):
		t.Fatal("worker did not reach local SMTP")
	}
	// Never send the SMTP greeting. Plain cancellation must still be bounded
	// by the transport's ten-second deadline, even without a parent deadline.
	cancel()
	select {
	case <-done:
	case <-time.After(12 * time.Second):
		t.Fatal("hung SMTP prevented bounded worker shutdown")
	}
	if a.redis.HGet(t.Context(), resetMailPrefix+"job:"+id, "lease").Val() == "" || a.redis.HGet(t.Context(), resetMailPrefix+"job:"+id, "attempts").Val() != "1" {
		t.Fatal("shutdown lost the recoverable claim")
	}
	if a.redis.Get(t.Context(), "password-reset:"+id).Val() != resetCredentialJSONForTest(t, a, user) {
		t.Fatal("shutdown lost the original credential")
	}
	makeResetMailDue(t, a, id)
	sends := 0
	restarted := &passwordResetMailer{api: a, send: func(_ context.Context, _, _, body string) error {
		sends++
		_, token, _ := strings.Cut(body, "/login?reset=")
		if tokenHash(strings.TrimSpace(token)) != id {
			t.Error("restart replaced the original credential")
		}
		return nil
	}}
	if processed, err := restarted.processNext(t.Context()); !processed || err != nil || sends != 1 {
		t.Fatal("restarted worker could not recover interrupted SMTP")
	}
	if a.redis.Exists(t.Context(), resetMailPrefix+"job:"+id).Val() != 0 {
		t.Fatal("recovered job was not acknowledged")
	}
}

func TestPasswordResetWorkerStartsAndStops(t *testing.T) {
	a, _ := resetQueueFixture(t)
	messages := authSMTPFixture(t)
	queueResetForTest(t, a, "known@example.test")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); StartPasswordResetWorker(ctx, a.db, a.redis, string(a.jwtSecret)) }()
	select {
	case <-messages:
	case <-time.After(2 * time.Second):
		cancel()
		<-done
		t.Fatal("background worker did not deliver to local SMTP")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("background worker did not stop")
	}
}

func TestPasswordResetQueuePayloadUsesDedicatedEncryptionKey(t *testing.T) {
	a, _ := resetQueueFixture(t)
	id := queueResetForTest(t, a, "known@example.test")
	ciphertext, err := a.redis.HGet(t.Context(), resetMailPrefix+"job:"+id, "payload").Bytes()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decryptIntegrationSecret(integrationEncryptionKey(string(a.jwtSecret)), ciphertext); err == nil {
		t.Fatal("queue reused integration encryption domain")
	}
	raw, err := decryptIntegrationSecret(a.resetMailEncryptionKey(), ciphertext)
	if err != nil {
		t.Fatal("queue payload could not decrypt")
	}
	var payload resetMailPayload
	if json.Unmarshal([]byte(strings.TrimRight(string(raw), "\x00")), &payload) != nil || payload.Email != "known@example.test" || tokenHash(payload.Token) != id {
		t.Fatal("encrypted payload lost sanitized request")
	}
}
