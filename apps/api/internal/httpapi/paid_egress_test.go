package httpapi

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
)

const paidEgressUnavailableMessage = "paid outbound delivery is unavailable: disabled by policy"

type paidEgressTestTransport func(*http.Request) (*http.Response, error)

func (f paidEgressTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func paidEgressHTTPFixture(t *testing.T, onSend func()) {
	t.Helper()
	previous := http.DefaultTransport
	http.DefaultTransport = paidEgressTestTransport(func(*http.Request) (*http.Response, error) {
		onSend()
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"messages":[{"id":"fixture-message"}]}`))}, nil
	})
	t.Cleanup(func() { http.DefaultTransport = previous })
	t.Setenv("WHATSAPP_ACCESS_TOKEN", "fixture-token")
	t.Setenv("WHATSAPP_PHONE_NUMBER_ID", "fixture-phone")
	t.Setenv("WHATSAPP_API_BASE", "https://provider.invalid")
	t.Setenv("APP_URL", "https://app.invalid")
}

func TestPaidEgressProductionBlocksEverySenderBeforeNetwork(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("PAID_EGRESS_ENABLED", "")
	var httpCalls atomic.Int32
	paidEgressHTTPFixture(t, func() { httpCalls.Add(1) })
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", port)
	var smtpCalls atomic.Int32
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			smtpCalls.Add(1)
			conn.Close()
		}
	}()
	t.Cleanup(func() { listener.Close(); <-done })
	for _, test := range paidEgressSenders(t.Context()) {
		t.Run(test.name, func(t *testing.T) {
			if got := test.send(); got != paidEgressUnavailableMessage {
				t.Fatal("sender did not return the fixed policy-unavailable error")
			}
		})
	}
	if httpCalls.Load() != 0 || smtpCalls.Load() != 0 {
		t.Fatal("disabled paid egress reached a network transport")
	}
}

func TestPaidEgressPolicy(t *testing.T) {
	for _, test := range []struct {
		name, environment, enabled string
		allowed                    bool
	}{
		{"production default", "production", "", false},
		{"production disabled", "production", "false", false},
		{"production malformed", "production", "tru", false},
		{"production numeric", "production", "1", false},
		{"production whitespace", "production", "  ", false},
		{"production opt in", "production", "true", true},
		{"normalized production", " Production ", "", false},
		{"normalized opt in", " Production ", " TRUE ", true},
		{"development default", "development", "", true},
		{"unset environment", "", "", true},
		{"test default", "test", "", true},
		{"development disabled", "development", "false", false},
		{"development malformed", "development", "yes", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("APP_ENV", test.environment)
			t.Setenv("PAID_EGRESS_ENABLED", test.enabled)
			err := requirePaidEgress()
			if test.allowed {
				if err != nil {
					t.Fatal("allowed policy rejected delivery")
				}
			} else if !errors.Is(err, errPaidEgressDisabled) || err.Error() != paidEgressUnavailableMessage {
				t.Fatal("disabled policy did not return the fixed sentinel error")
			}
		})
	}
	t.Run("absent production opt in", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("PAID_EGRESS_ENABLED", "")
		if err := os.Unsetenv("PAID_EGRESS_ENABLED"); err != nil {
			t.Fatal(err)
		}
		if !errors.Is(requirePaidEgress(), errPaidEgressDisabled) {
			t.Fatal("absent production opt in allowed delivery")
		}
	})
}

func TestPaidEgressAllowedSenders(t *testing.T) {
	for _, policy := range []struct{ name, environment, enabled string }{
		{"production opt in", "production", "true"},
		{"development default", "development", ""},
	} {
		t.Run(policy.name, func(t *testing.T) {
			t.Setenv("APP_ENV", policy.environment)
			t.Setenv("PAID_EGRESS_ENABLED", policy.enabled)
			messages := authSMTPFixture(t)
			var httpCalls int
			paidEgressHTTPFixture(t, func() { httpCalls++ })
			for _, test := range paidEgressSenders(t.Context()) {
				t.Run(test.name, func(t *testing.T) {
					if test.send() != "" {
						t.Fatal("allowed sender failed to deliver to fixture")
					}
				})
			}
			if len(messages) != 3 || httpCalls != 3 {
				t.Fatal("allowed senders did not reach all SMTP and HTTP fixtures")
			}
		})
	}
}

func TestPaidEgressReportRechecksEachWhatsAppRecipient(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	var calls int
	paidEgressHTTPFixture(t, func() {
		calls++
		t.Setenv("PAID_EGRESS_ENABLED", "false")
	})
	status, message := deliverReport(t.Context(), nil, "company", "run", "fixture-secret", "whatsapp", []string{"77001234567", "77001234568"}, "subject", reportData{}, []byte("report"), "report.txt", "text/plain")
	if status != "failed" || message != paidEgressUnavailableMessage || calls != 1 {
		t.Fatal("report did not stop sending after paid egress was disabled")
	}
}

func paidEgressSenders(ctx context.Context) []struct {
	name string
	send func() string
} {
	a := &api{whatsappToken: "fixture-token", whatsappPhoneID: "fixture-phone", whatsappAPIBase: "https://provider.invalid", whatsappGraphVersion: "v23.0", whatsappTemplate: "fixture-template"}
	return []struct {
		name string
		send func() string
	}{
		{"smtp plain", func() string {
			return paidEgressErrorText(sendEmailWithTimeout(ctx, "recipient@example.test", "subject", "body"))
		}},
		{"smtp attachment", func() string {
			return paidEgressErrorText(sendEmailAttachment(ctx, "recipient@example.test", "subject", "body", []byte("report"), "report.txt", "text/plain"))
		}},
		{"whatsapp text", func() string { _, err := sendWhatsAppText(ctx, "77001234567", "body"); return paidEgressErrorText(err) }},
		{"whatsapp otp", func() string {
			return paidEgressErrorText(a.sendWhatsAppOTP(httptest.NewRequest("POST", "/", nil), "77001234567", "123456"))
		}},
		{"report email", func() string { return paidEgressReportError(ctx, "email") }},
		{"report whatsapp", func() string { return paidEgressReportError(ctx, "whatsapp") }},
	}
}

func paidEgressErrorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func paidEgressReportError(ctx context.Context, channel string) string {
	recipient := "recipient@example.test"
	if channel == "whatsapp" {
		recipient = "77001234567"
	}
	status, message := deliverReport(ctx, nil, "company", "run", "fixture-secret", channel, []string{recipient}, "subject", reportData{}, []byte("report"), "report.txt", "text/plain")
	if status == "sent" {
		return ""
	}
	if status != "failed" {
		return "unexpected report status"
	}
	return message
}
