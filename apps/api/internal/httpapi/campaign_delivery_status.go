package httpapi

import (
	"context"
	"net"
	"net/http"
	"strings"
	"time"
)

func campaignEmailTransport(host string) string {
	if strings.EqualFold(strings.TrimSpace(host), "mailpit") {
		return "test"
	}
	return "external"
}

func (a *api) campaignDeliveryStatus(w http.ResponseWriter, r *http.Request) {
	host := envValue("SMTP_HOST", "mailpit")
	ctx, cancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(host, envValue("SMTP_PORT", "1025")))
	if err == nil {
		_ = conn.Close()
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{
		"channel":            "email",
		"mode":               campaignEmailTransport(host),
		"smtpReachable":      err == nil,
		"telegramConfigured": telegramConfigured(),
		"emailEnabled":       a.campaignChannelEnabled(r.Context(), companyID(r), "email"),
		"telegramEnabled":    a.campaignChannelEnabled(r.Context(), companyID(r), "telegram"),
	}})
}
