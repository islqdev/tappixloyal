package httpapi

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

func resetCredentialJSONForTest(t *testing.T, a *api, user string) string {
	t.Helper()
	var hash string
	var epoch int64
	if err := a.db.QueryRow(t.Context(), "SELECT password_hash,auth_epoch FROM users WHERE id=$1", user).Scan(&hash, &epoch); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(passwordResetCredential{UserID: user, CredentialVersion: authCredentialVersion(hash, epoch)})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func deliveredResetToken(t *testing.T, a *api) string {
	t.Helper()
	queueResetForTest(t, a, "known@example.test")
	var token string
	w := &passwordResetMailer{api: a, send: func(_ context.Context, _, _, body string) error {
		_, token, _ = strings.Cut(body, "/login?reset=")
		token = strings.TrimSpace(token)
		return nil
	}}
	if processed, err := w.processNext(t.Context()); !processed || err != nil || token == "" {
		t.Fatal("reset link was not delivered")
	}
	return token
}

func TestPasswordResetInvalidatesOtherOutstandingLinks(t *testing.T) {
	a, user := resetQueueFixture(t)
	older := deliveredResetToken(t, a)
	newer := deliveredResetToken(t, a)
	if w := authCall(a.resetPassword, resetPasswordInput{newer, "new-valid-password"}); w.Code != 200 {
		t.Fatalf("current reset failed: %d", w.Code)
	}
	if w := authCall(a.resetPassword, resetPasswordInput{older, "obsolete-password"}); w.Code != 410 {
		t.Errorf("older link status = %d, want 410", w.Code)
	}
	var hash string
	if err := a.db.QueryRow(t.Context(), "SELECT password_hash FROM users WHERE id=$1", user).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte("new-valid-password")) != nil {
		t.Error("obsolete link changed the password")
	}
	fresh := deliveredResetToken(t, a)
	if w := authCall(a.resetPassword, resetPasswordInput{fresh, "next-valid-password"}); w.Code != 200 {
		t.Fatalf("fresh link failed: %d", w.Code)
	}
}

func TestPasswordResetDistinctLinksAreSerialized(t *testing.T) {
	a, _ := resetQueueFixture(t)
	tokens := []string{deliveredResetToken(t, a), deliveredResetToken(t, a)}
	start := make(chan struct{})
	codes := make(chan int, len(tokens))
	var workers sync.WaitGroup
	for _, token := range tokens {
		workers.Add(1)
		go func() {
			defer workers.Done()
			<-start
			codes <- authCall(a.resetPassword, resetPasswordInput{token, "parallel-password"}).Code
		}()
	}
	close(start)
	workers.Wait()
	close(codes)
	successes, expired := 0, 0
	for code := range codes {
		switch code {
		case 200:
			successes++
		case 410:
			expired++
		default:
			t.Errorf("unexpected reset status %d", code)
		}
	}
	if successes != 1 || expired != 1 {
		t.Fatalf("resets: %d successful, %d expired; want one each", successes, expired)
	}
}

func TestPasswordResetRejectsChangedCredentialsAndLegacyRecords(t *testing.T) {
	for _, change := range []string{"password", "mfa-epoch", "legacy"} {
		t.Run(change, func(t *testing.T) {
			a, user := resetQueueFixture(t)
			token := deliveredResetToken(t, a)
			switch change {
			case "password":
				if _, err := a.db.Exec(t.Context(), "UPDATE users SET password_hash='new-credential' WHERE id=$1", user); err != nil {
					t.Fatal(err)
				}
			case "mfa-epoch":
				if _, err := a.db.Exec(t.Context(), "UPDATE users SET auth_epoch=auth_epoch+1 WHERE id=$1", user); err != nil {
					t.Fatal(err)
				}
			case "legacy":
				if err := a.redis.Set(t.Context(), "password-reset:"+tokenHash(token), user, time.Minute).Err(); err != nil {
					t.Fatal(err)
				}
			}
			if w := authCall(a.resetPassword, resetPasswordInput{token, "new-valid-password"}); w.Code != 410 {
				t.Fatalf("stale reset status = %d, want 410", w.Code)
			}
		})
	}
}

func TestPasswordResetRetryDoesNotRebindAnOldLink(t *testing.T) {
	a, user := resetQueueFixture(t)
	id := queueResetForTest(t, a, "known@example.test")
	sends := 0
	w := &passwordResetMailer{api: a, send: func(context.Context, string, string, string) error { sends++; return nil }}
	claim, err := w.claim(t.Context())
	if err != nil || claim == nil {
		t.Fatal("claim failed")
	}
	if outcome, err := w.deliver(t.Context(), claim); err != nil || outcome != "sent" {
		t.Fatal("initial delivery failed")
	}
	// SMTP accepted the link, but the worker exited before acknowledging it.
	if _, err := a.db.Exec(t.Context(), "UPDATE users SET password_hash='changed-elsewhere' WHERE id=$1", user); err != nil {
		t.Fatal(err)
	}
	makeResetMailDue(t, a, id)
	if processed, err := w.processNext(t.Context()); !processed || err != nil {
		t.Fatal("retry processing failed")
	}
	if sends != 1 || a.redis.Exists(t.Context(), "password-reset:"+id).Val() != 0 {
		t.Fatal("retry retained or rebound an obsolete credential")
	}
}
