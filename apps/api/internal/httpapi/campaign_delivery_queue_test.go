package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
)

func TestCampaignSendQueuesDeliveryOutsideHTTPRequest(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)

	var campaignID string
	f.row(t, `INSERT INTO marketing_campaigns(company_id,name,subject,body,segment)
		VALUES($1,'Queued fixture','Safe subject','Hello {{name}}','all') RETURNING id`, &campaignID, f.companies[0])

	var calls atomic.Int32
	previous := campaignEmailSend
	campaignEmailSend = func(context.Context, string, string, string) error {
		calls.Add(1)
		return nil
	}
	t.Cleanup(func() { campaignEmailSend = previous })

	response := f.call(http.MethodPost, fmt.Sprintf("/api/v1/campaigns/%s/send", campaignID), token, "", "")
	tenantGuestStatus(t, response, http.StatusAccepted)
	if got := calls.Load(); got != 0 {
		t.Fatalf("HTTP request performed %d deliveries", got)
	}
	var recipientStatus, campaignStatus string
	if err := f.a.db.QueryRow(t.Context(), `SELECT status FROM campaign_recipients WHERE campaign_id=$1`, campaignID).Scan(&recipientStatus); err != nil {
		t.Fatal(err)
	}
	if recipientStatus != "queued" {
		t.Fatalf("recipient status %q, want queued", recipientStatus)
	}

	processed, err := processCampaignDelivery(t.Context(), f.a.db)
	if err != nil {
		t.Fatal(err)
	}
	if !processed || calls.Load() != 1 {
		t.Fatalf("processed=%v deliveries=%d, want true/1", processed, calls.Load())
	}
	if err := f.a.db.QueryRow(t.Context(), `SELECT status FROM marketing_campaigns WHERE id=$1`, campaignID).Scan(&campaignStatus); err != nil {
		t.Fatal(err)
	}
	if campaignStatus != "sent" {
		t.Fatalf("campaign status %q, want sent", campaignStatus)
	}
}
