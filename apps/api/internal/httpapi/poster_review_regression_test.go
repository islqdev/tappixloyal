package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"testing"
	"time"

	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

func posterInboundFixture(t *testing.T, p *posterJobFixture) (string, string) {
	t.Helper()
	var endpoint, delivery string
	p.f.row(t, `INSERT INTO webhook_endpoints(company_id,connection_id,direction,name,inbound_key,encrypted_secret,secret_prefix) VALUES($1,$2,'inbound','Synthetic','synthetic-routing',$3,'test') RETURNING id`, &endpoint, p.company, p.connection, []byte("synthetic"))
	p.f.row(t, `INSERT INTO webhook_deliveries(company_id,endpoint_id,event_type,event_id,direction,status) VALUES($1,$2,'transaction.refund','synthetic-event','inbound','pending') RETURNING id`, &delivery, p.company, endpoint)
	payload, _ := json.Marshal(map[string]string{"endpointId": endpoint, "eventId": "synthetic-event", "eventType": "transaction.refund", "externalId": "sale-X"})
	p.f.exec(t, `UPDATE integration_jobs SET job_type='poster_webhook_transaction',payload=$2 WHERE id=$1`, p.job, payload)
	return endpoint, delivery
}

func TestPosterJobRefundCannotMutateAnotherConnection(t *testing.T) {
	p := newPosterJobFixture(t)
	var other string
	p.f.row(t, `INSERT INTO integration_connections(company_id,provider,name,status) VALUES($1,'poster','Other account','active') RETURNING id`, &other, p.company)
	original, err := posintegration.NewService(p.db).Ingest(t.Context(), posintegration.CanonicalTransaction{CompanyID: p.company, ConnectionID: other, Provider: "poster", ExternalID: "sale-X", Status: "completed", OccurredAt: time.Now(), GrossAmount: 100, NetAmount: 100, CashPaidAmount: 100, Currency: "KZT"})
	if err != nil {
		t.Fatal(err)
	}
	p.f.exec(t, `UPDATE integration_connections SET status='disabled' WHERE id=$1`, other)
	posterInboundFixture(t, p)
	client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
		return posterJobResponse(r, 200, `{"response":{"transaction_id":"sale-X","status":"refund","date_close":"2026-11-05 10:00:00","sum":"10000","payed_sum":"10000"}}`), nil
	})}
	_ = processNextPosterJob(t.Context(), p.db, p.key, client)
	var status string
	p.f.row(t, `SELECT status FROM sales_transactions WHERE id=$1`, &status, original.TransactionID)
	var count int
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM sales_transactions WHERE original_transaction_id=$1`, original.TransactionID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if status != "completed" || count != 0 {
		t.Fatalf("connection B refunded disabled A: original=%s refunds=%d", status, count)
	}
}

func TestPosterJobFinalCrashTerminatesInboundDelivery(t *testing.T) {
	p := newPosterJobFixture(t)
	_, delivery := posterInboundFixture(t, p)
	p.f.exec(t, `UPDATE integration_jobs SET status='processing',attempts=max_attempts,started_at=now()-interval '1 day' WHERE id=$1`, p.job)
	if err := recoverPosterJobs(t.Context(), p.db); err != nil {
		t.Fatal(err)
	}
	var status string
	var attempts int
	var processed *time.Time
	if err := p.db.QueryRow(t.Context(), `SELECT status,attempts,processed_at FROM webhook_deliveries WHERE id=$1`, delivery).Scan(&status, &attempts, &processed); err != nil {
		t.Fatal(err)
	}
	if status != "dead" || attempts != 3 || processed == nil {
		t.Fatalf("terminal job left inbound delivery: status=%s attempts=%d processed=%v", status, attempts, processed)
	}
}

func TestPosterCustomerJobExactBudgetProbesWithoutExtraWrite(t *testing.T) {
	for _, overflow := range []bool{false, true} {
		t.Run(fmt.Sprint(overflow), func(t *testing.T) {
			p := newPosterJobFixture(t)
			calls := 0
			records := make([]map[string]string, 100)
			for i := range records {
				records[i] = map[string]string{"client_id": fmt.Sprint(i)}
			}
			page, _ := json.Marshal(map[string]any{"response": records})
			client := &http.Client{Transport: posterJobTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
				if offset < posterJobRecords {
					return posterJobResponse(r, 200, string(page)), nil
				}
				body := `{"response":[]}`
				if overflow {
					body = `{"response":[{"client_id":"overflow"}]}`
				}
				return posterJobResponse(r, 200, body), nil
			})}
			result, err := importPosterCustomers(t.Context(), p.db, posintegration.NewPosterAdapter(client, "https://poster.invalid/api"), posintegration.Connection{CompanyID: p.company, ID: p.connection, Credentials: map[string]string{"accessToken": "synthetic"}})
			if overflow && err == nil {
				t.Error("overflow page succeeded")
			}
			if !overflow && (err != nil || result["imported"] != posterJobRecords) {
				t.Errorf("exact budget result=%v err=%v", result, err)
			}
			if calls != posterJobPages+1 {
				t.Errorf("requests=%d want=%d", calls, posterJobPages+1)
			}
			var n int
			if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM integration_customer_links WHERE connection_id=$1 AND external_customer_id='overflow'`, p.connection).Scan(&n); err != nil || n != 0 {
				t.Fatalf("overflow writes=%d err=%v", n, err)
			}
		})
	}
}

func TestPosterRefundGuardChecksActualConnectionInsideTransaction(t *testing.T) {
	p := newPosterJobFixture(t)
	original, err := posintegration.NewService(p.db).Ingest(t.Context(), posintegration.CanonicalTransaction{CompanyID: p.company, ConnectionID: p.connection, Provider: "poster", ExternalID: "actual-owner", Status: "completed", OccurredAt: time.Now(), GrossAmount: 100, NetAmount: 100, CashPaidAmount: 100, Currency: "KZT"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := claimPosterJob(t.Context(), p.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer r.close()
	ctx := context.WithValue(t.Context(), posterJobContextKey{}, r)
	service, err := posterRefundService(ctx, p.db, original.TransactionID)
	if err != nil {
		t.Fatal(err)
	}
	var other string
	p.f.row(t, `INSERT INTO integration_connections(company_id,provider,name,status) VALUES($1,'poster','Changed owner','disabled') RETURNING id`, &other, p.company)
	// The connection changes after the worker's lookup/service construction.
	p.f.exec(t, `UPDATE sales_transactions SET integration_connection_id=$2 WHERE id=$1`, original.TransactionID, other)
	if _, err = service.Refund(ctx, posintegration.RefundInput{CompanyID: p.company, OriginalID: original.TransactionID, ExternalID: "wrong-owner-refund", Amount: 10, Reason: "Synthetic"}); !errors.Is(err, errPosterOwnership) {
		t.Fatalf("actual original ownership guard=%v", err)
	}
	var status string
	p.f.row(t, `SELECT status FROM sales_transactions WHERE id=$1`, &status, original.TransactionID)
	if status != "completed" {
		t.Fatalf("wrong-owner original mutated: %s", status)
	}
}
