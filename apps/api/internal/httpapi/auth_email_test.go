package httpapi

import (
	"bufio"
	"context"
	"encoding/base64"
	"fmt"
	"net"
	"net/textproto"
	"strings"
	"testing"
	"time"
)

func authSMTPFixture(t *testing.T) <-chan string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", port)
	t.Setenv("SMTP_TLS", "false")
	t.Setenv("SMTP_USERNAME", "fixture-user")
	t.Setenv("SMTP_PASSWORD", "fixture-password")
	messages := make(chan string, 4)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			func() {
				defer conn.Close()
				conn.SetDeadline(time.Now().Add(2 * time.Second))
				reader := textproto.NewReader(bufio.NewReader(conn))
				fmt.Fprint(conn, "220 localhost fixture\r\n")
				authenticated := false
				for {
					line, err := reader.ReadLine()
					if err != nil {
						return
					}
					switch {
					case strings.HasPrefix(line, "EHLO"):
						fmt.Fprint(conn, "250-localhost\r\n250 AUTH PLAIN\r\n")
					case strings.HasPrefix(line, "AUTH PLAIN "):
						credentials, _ := base64.StdEncoding.DecodeString(strings.TrimPrefix(line, "AUTH PLAIN "))
						authenticated = string(credentials) == "\x00fixture-user\x00fixture-password"
						if authenticated {
							fmt.Fprint(conn, "235 authenticated\r\n")
						} else {
							fmt.Fprint(conn, "535 rejected\r\n")
						}
					case strings.HasPrefix(line, "MAIL"), strings.HasPrefix(line, "RCPT"):
						if authenticated {
							fmt.Fprint(conn, "250 accepted\r\n")
						} else {
							fmt.Fprint(conn, "530 authentication required\r\n")
						}
					case line == "DATA":
						fmt.Fprint(conn, "354 send message\r\n")
						body, err := reader.ReadDotBytes()
						if err != nil {
							return
						}
						messages <- string(body)
						fmt.Fprint(conn, "250 queued\r\n")
					case line == "QUIT":
						fmt.Fprint(conn, "221 bye\r\n")
						return
					default:
						fmt.Fprint(conn, "500 unsupported\r\n")
					}
				}
			}()
		}
	}()
	return messages
}

func TestAuthEmailsUseAuthenticatedSMTP(t *testing.T) {
	a, user := resetQueueFixture(t)
	messages := authSMTPFixture(t)
	if _, err := a.db.Exec(t.Context(), "UPDATE users SET email='fixture@example.test' WHERE id=$1", user); err != nil {
		t.Fatal(err)
	}
	known := authCall(a.forgotPassword, forgotPasswordInput{"fixture@example.test"})
	unknown := authCall(a.forgotPassword, forgotPasswordInput{"unknown@example.test"})
	if known.Code != 200 || known.Body.String() != unknown.Body.String() {
		t.Fatal("forgot-password reveals account existence")
	}
	worker := &passwordResetMailer{api: a, send: sendEmailWithTimeout}
	for range 2 {
		if processed, err := worker.processNext(t.Context()); err != nil || !processed {
			t.Fatal("queued reset mail was not processed")
		}
	}
	select {
	case body := <-messages:
		if !strings.Contains(body, "Subject: Tappix password reset") || !strings.Contains(body, "/login?reset=") {
			t.Fatal("reset email missing")
		}
		_, token, _ := strings.Cut(body, "/login?reset=")
		key := "password-reset:" + tokenHash(strings.TrimSpace(token))
		t.Cleanup(func() { a.redis.Del(context.Background(), key) })
	case <-time.After(2 * time.Second):
		t.Fatal("reset email did not authenticate to SMTP")
	}
	a.sendProvisioningInvite("fixture@example.test", "Fixture", "Workspace", "https://example.test/join/fixture")
	select {
	case body := <-messages:
		if !strings.Contains(body, "https://example.test/join/fixture") {
			t.Fatal("invite content missing")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("invite did not authenticate to SMTP")
	}
	select {
	case <-messages:
		t.Fatal("unknown account sent mail")
	default:
	}
}

func TestAuthResetDeliveryFailureKeepsGenericResponseAndRemovesToken(t *testing.T) {
	a, user := resetQueueFixture(t)
	_ = authSMTPFixture(t)
	t.Setenv("SMTP_TLS", "true")
	if _, err := a.db.Exec(t.Context(), "UPDATE users SET email='fixture@example.test' WHERE id=$1", user); err != nil {
		t.Fatal(err)
	}
	known := authCall(a.forgotPassword, forgotPasswordInput{"fixture@example.test"})
	unknown := authCall(a.forgotPassword, forgotPasswordInput{"unknown@example.test"})
	if known.Code != 200 || known.Body.String() != unknown.Body.String() {
		t.Fatal("delivery failure exposed account existence")
	}
	worker := &passwordResetMailer{api: a, send: sendEmailWithTimeout}
	// One unknown address is discarded, and the known address exhausts its
	// three bounded attempts. Only tests advance the scheduled retry time.
	for range 4 {
		ids, err := a.redis.ZRange(t.Context(), resetMailKeys[0], 0, -1).Result()
		if err != nil {
			t.Fatal(err)
		}
		for _, id := range ids {
			makeResetMailDue(t, a, id)
		}
		if processed, _ := worker.processNext(t.Context()); !processed {
			t.Fatal("queued delivery was not attempted")
		}
	}
	if a.redis.ZCard(t.Context(), resetMailKeys[0]).Val() != 0 {
		t.Fatal("failed delivery was not bounded")
	}
	keys := a.redis.Scan(t.Context(), 0, "password-reset:*", 100).Iterator()
	for keys.Next(t.Context()) {
		value, err := a.redis.Get(t.Context(), keys.Val()).Result()
		if err == nil && value == user {
			t.Fatal("failed delivery left reset credential usable")
		}
	}
	if err := keys.Err(); err != nil {
		t.Fatal(err)
	}
}

func TestAuthSMTPRequiresConfiguredTLS(t *testing.T) {
	messages := authSMTPFixture(t)
	t.Setenv("SMTP_TLS", "true")
	if err := sendEmailWithTimeout(t.Context(), "fixture@example.test", "test", "test"); err == nil {
		t.Fatal("TLS-required delivery used plaintext")
	}
	select {
	case <-messages:
		t.Fatal("TLS failure delivered message")
	default:
	}
}

func TestAuthSMTPHonorsDeadline(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", port)
	done := make(chan struct{})
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			defer conn.Close()
			<-done
		}
	}()
	defer close(done)
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	started := time.Now()
	if err := sendEmailWithTimeout(ctx, "fixture@example.test", "test", "test"); err == nil {
		t.Fatal("stalled SMTP succeeded")
	}
	if time.Since(started) > time.Second {
		t.Fatal("SMTP ignored request deadline")
	}
}
