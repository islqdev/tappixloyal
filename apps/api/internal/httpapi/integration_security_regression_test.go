package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

func integrationAPIKey(t *testing.T, f *tenantGuestFixture, company string, scopes ...string) string {
	t.Helper()
	secret := "tpx_test_" + strings.ReplaceAll(company, "-", "")
	sum := sha256.Sum256([]byte(secret))
	f.exec(t, `INSERT INTO api_keys(company_id,name,secret_hash,prefix,scopes)
		VALUES($1,'security regression',$2,'tpx_test',$3)`, company, hex.EncodeToString(sum[:]), scopes)
	return secret
}

func integrationConnection(t *testing.T, f *tenantGuestFixture, company string) string {
	t.Helper()
	var id string
	f.row(t, `INSERT INTO integration_connections(company_id,provider,name,status)
		VALUES($1,'test','Security regression','active') RETURNING id`, &id, company)
	return id
}

func callIntegration(f *tenantGuestFixture, method, path, key, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Tappix-API-Key", key)
	rec := httptest.NewRecorder()
	f.h.ServeHTTP(rec, req)
	return rec
}

func TestExpiredSubscriptionCannotUseIntegrationAPIKey(t *testing.T) {
	f := newTenantGuestFixture(t)
	connection := integrationConnection(t, f, f.companies[0])
	key := integrationAPIKey(t, f, f.companies[0], "transactions.read")
	f.exec(t, `UPDATE subscriptions SET status='active',current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, f.companies[0])

	body := fmt.Sprintf(`{"connectionId":%q,"provider":"test","externalId":"expired-quote","status":"completed","occurredAt":%q,"grossAmount":1000,"netAmount":1000,"currency":"KZT"}`,
		connection, time.Now().UTC().Format(time.RFC3339))
	w := callIntegration(f, http.MethodPost, "/api/v1/integrations/transactions/quote", key, body)
	if w.Code != http.StatusPaymentRequired || !strings.Contains(w.Body.String(), "SUBSCRIPTION_EXPIRED") {
		t.Fatalf("expired subscription used API key: %d %s", w.Code, w.Body.String())
	}
}

func TestExpiredSubscriptionCannotBeBypassedByQueuedIntegrationRefund(t *testing.T) {
	f := newTenantGuestFixture(t)
	connection := integrationConnection(t, f, f.companies[0])
	var originalID string
	f.row(t, `INSERT INTO sales_transactions(company_id,integration_connection_id,provider,external_id,status,occurred_at,gross_amount,net_amount,currency,sandbox)
		VALUES($1,$2,'test','refund-original','completed',now(),1000,1000,'KZT',false) RETURNING id`, &originalID, f.companies[0], connection)
	f.exec(t, `UPDATE subscriptions SET status='active',current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, f.companies[0])

	_, err := posintegration.NewService(f.a.db).Refund(t.Context(), posintegration.RefundInput{
		CompanyID:  f.companies[0],
		OriginalID: originalID,
		ExternalID: "queued-after-expiry",
		Amount:     1000,
		Reason:     "security regression",
	})
	if !errors.Is(err, posintegration.ErrSubscriptionInactive) {
		t.Fatalf("queued refund bypassed expired subscription: %v", err)
	}
}

func TestIntegrationRejectsCampaignFromAnotherCompany(t *testing.T) {
	f := newTenantGuestFixture(t)
	connection := integrationConnection(t, f, f.companies[0])
	key := integrationAPIKey(t, f, f.companies[0], "transactions.write")
	var foreignCampaign string
	f.row(t, `INSERT INTO marketing_campaigns(company_id,name,channel,subject,body,segment,status)
		VALUES($1,'Foreign','email','Fixture','Fixture','all','draft') RETURNING id`, &foreignCampaign, f.companies[1])

	body := fmt.Sprintf(`{"connectionId":%q,"branchId":%q,"customerId":%q,"campaignId":%q,"provider":"test","externalId":"foreign-campaign","status":"completed","occurredAt":%q,"grossAmount":1000,"netAmount":1000,"currency":"KZT"}`,
		connection, f.branches[0], f.customers[0], foreignCampaign, time.Now().UTC().Format(time.RFC3339))
	w := callIntegration(f, http.MethodPost, "/api/v1/integrations/transactions", key, body)
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "TENANT_REFERENCE_INVALID") {
		t.Fatalf("foreign campaign accepted: %d %s", w.Code, w.Body.String())
	}
}

func TestAutomationSubjectRejectsMailHeaderInjectionBeforeDatabase(t *testing.T) {
	for _, subject := range []string{"Offer\r\nReply-To: attacker@example.test", "Offer\nBcc: attacker@example.test", "Offer\x00hidden"} {
		body, err := json.Marshal(map[string]any{"channel": "email", "subject": subject, "message": "Hello"})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPatch, "/api/v1/campaign-automations/test", strings.NewReader(string(body)))
		req.SetPathValue("id", "00000000-0000-0000-0000-000000000001")
		rec := httptest.NewRecorder()
		(&api{}).updateCampaignAutomation(rec, req)
		if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "INVALID_SUBJECT") {
			t.Fatalf("unsafe subject accepted: %q -> %d %s", subject, rec.Code, rec.Body.String())
		}
	}
}

func TestPosterCallbackURLUsesPublicEndpointIDNotInboundSecret(t *testing.T) {
	const endpointID = "11111111-2222-4333-8444-555555555555"
	const inboundSecret = "opaque-inbound-secret"
	callback := posterCallbackURL("https://app.example.test", endpointID)
	parsed, err := url.Parse(callback)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.RawQuery != "" || strings.Contains(callback, inboundSecret) || parsed.Path != "/api/v1/integrations/poster/"+endpointID {
		t.Fatalf("Poster callback must contain only the public endpoint ID: %s", callback)
	}
}

func TestPosterRefundDecisionIgnoresUntrustedWebhookEventType(t *testing.T) {
	if posterTransactionIsRefund("completed") {
		t.Fatal("a completed provider transaction must not become a refund because of webhook input")
	}
	for _, status := range []string{"cancelled", "refunded", "partially_refunded"} {
		if !posterTransactionIsRefund(status) {
			t.Fatalf("trusted provider status %q must be treated as a refund", status)
		}
	}
}

func TestPosterWebhookRoutesByPublicEndpointIDNotInboundSecret(t *testing.T) {
	t.Setenv("TAPPIX_POS_INTEGRATIONS_ENABLED", "true")
	f := newTenantGuestFixture(t)
	var connectionID, endpointID string
	f.row(t, `INSERT INTO integration_connections(company_id,provider,name,status)
		VALUES($1,'poster','Poster security regression','active') RETURNING id`, &connectionID, f.companies[0])
	const inboundSecret = "legacy-secret-that-must-not-be-a-route"
	f.row(t, `INSERT INTO webhook_endpoints(company_id,connection_id,direction,name,inbound_key,encrypted_secret,secret_prefix)
		VALUES($1,$2,'inbound','Poster inbound',$3,$4,'legacy') RETURNING id`, &endpointID, f.companies[0], connectionID, inboundSecret, []byte("unused-encrypted-secret"))

	body := `{"event":"transaction.closed","transaction_id":"poster-check-42","event_id":"poster-event-42"}`
	legacy := callIntegration(f, http.MethodPost, "/api/v1/integrations/poster/"+inboundSecret, "", body)
	if legacy.Code != http.StatusNotFound {
		t.Fatalf("legacy inbound secret still accepted in URL: %d %s", legacy.Code, legacy.Body.String())
	}
	current := callIntegration(f, http.MethodPost, "/api/v1/integrations/poster/"+endpointID, "", body)
	if current.Code != http.StatusAccepted {
		t.Fatalf("public endpoint ID was not accepted: %d %s", current.Code, current.Body.String())
	}
}
