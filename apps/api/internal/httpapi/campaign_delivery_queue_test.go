package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type campaignRecipientQueryCounter struct {
	inserts atomic.Int32
}

func (c *campaignRecipientQueryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if strings.Contains(data.SQL, "INSERT INTO campaign_recipients") {
		c.inserts.Add(1)
	}
	return ctx
}

func (*campaignRecipientQueryCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {
}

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

func TestCampaignSendQueuesRecipientsInSingleStatement(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	for i := 0; i < 3; i++ {
		f.exec(t, `INSERT INTO customers(company_id,first_name,phone,email) VALUES($1,$2,$3,$4)`,
			f.companies[0], fmt.Sprintf("Batch %d", i), fmt.Sprintf("+7700222000%d", i), fmt.Sprintf("batch-%d@example.test", i))
	}
	var campaignID string
	f.row(t, `INSERT INTO marketing_campaigns(company_id,name,subject,body,segment,holdout_percent,holdout_seed)
		VALUES($1,'Batch fixture','Safe subject','Hello {{name}}','all',10,'batch-seed') RETURNING id`, &campaignID, f.companies[0])

	counter := &campaignRecipientQueryCounter{}
	cfg := f.a.db.Config()
	cfg.ConnConfig.Tracer = counter
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)

	r := httptest.NewRequest(http.MethodPost, "/api/v1/campaigns/"+campaignID+"/send", nil)
	r.SetPathValue("id", campaignID)
	r = r.WithContext(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: f.companies[0], Subject: f.owners[0], Role: "company_owner"}))
	w := httptest.NewRecorder()
	(&api{db: db, redis: f.a.redis, jwtSecret: f.a.jwtSecret}).sendCampaign(w, r)
	if w.Code != http.StatusAccepted {
		t.Fatalf("status = %d, want 202: %s", w.Code, w.Body.String())
	}
	var recipients int
	if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM campaign_recipients WHERE campaign_id=$1`, campaignID).Scan(&recipients); err != nil {
		t.Fatal(err)
	}
	if recipients != 4 {
		t.Fatalf("recipients = %d, want 4", recipients)
	}
	rows, err := f.a.db.Query(t.Context(), `SELECT customer_id::text,status,experiment_group FROM campaign_recipients WHERE campaign_id=$1`, campaignID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var customerID, status, group string
		if err := rows.Scan(&customerID, &status, &group); err != nil {
			t.Fatal(err)
		}
		wantStatus, wantGroup := "queued", "treatment"
		if campaignHoldout("batch-seed", customerID, 10) {
			wantStatus, wantGroup = "held_out", "holdout"
		}
		if status != wantStatus || group != wantGroup {
			t.Fatalf("customer %s status/group = %s/%s, want %s/%s", customerID, status, group, wantStatus, wantGroup)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if got := counter.inserts.Load(); got != 1 {
		t.Fatalf("recipient queue used %d INSERT statements, want 1", got)
	}
}
