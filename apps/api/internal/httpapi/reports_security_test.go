package httpapi

import (
	"context"
	"encoding/csv"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

type reportRedirectFixture struct{ initial, private int }

func (f *reportRedirectFixture) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host == "93.184.216.34" {
		f.initial++
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": []string{"http://127.0.0.1/private"}}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	}
	if r.URL.Host == "127.0.0.1" {
		f.private++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	}
	return nil, context.Canceled
}

func TestReportCSVNeutralizesCompanyFormula(t *testing.T) {
	for _, name := range []string{"=1+1", "+1+1", "@SUM(1,2)", "\t=1+1"} {
		body, _, _, err := renderReport("csv", reportData{Company: name})
		if err != nil {
			t.Fatal(err)
		}
		rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(string(body), "\uFEFF"))).ReadAll()
		if err != nil {
			t.Fatal(err)
		}
		if rows[1][1] != spreadsheetCSVText(name) {
			t.Errorf("unsafe company cell: %q", rows[1][1])
		}
	}
}

func TestRestrictedCompanyCannotGenerateOrDeliverReport(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("PAID_EGRESS_ENABLED", "true")
	var schedule string
	f.row(t, `INSERT INTO report_schedules(company_id,name,report_type,channel,frequency,next_run_at) VALUES($1,'Fixture','summary','email','daily',now()-interval '1 hour') RETURNING id`, &schedule, f.companies[0])
	f.exec(t, `INSERT INTO report_runs(company_id,schedule_id,idempotency_key,status,format) VALUES($1,$2,'existing','queued','summary')`, f.companies[0], schedule)
	f.exec(t, `UPDATE companies SET status='blocked' WHERE id=$1`, f.companies[0])
	if _, err := queueReportRun(t.Context(), f.a.db, f.companies[0], schedule, "new"); err == nil {
		t.Error("blocked company queued a report")
	}
	processDueReportSchedules(t.Context(), f.a.db)
	if processNextReportRun(t.Context(), f.a.db, "fixture") {
		t.Error("blocked company job was claimed")
	}
	var count int
	if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM report_runs WHERE company_id=$1`, f.companies[0]).Scan(&count); err != nil || count != 1 {
		t.Fatalf("unexpected queue: %d %v", count, err)
	}
	if _, err := loadReportData(t.Context(), f.a.db, f.companies[0]); err == nil {
		t.Error("report data loaded for blocked company")
	}
	for _, channel := range []string{"email", "whatsapp", "webhook"} {
		status, detail := deliverReport(t.Context(), f.a.db, f.companies[0], "unused", "fixture", channel, []string{"unused"}, "Fixture", reportData{}, nil, "", "")
		if status != "failed" || detail != "Компания недоступна для отправки отчёта" {
			t.Errorf("%s did not stop at company restriction: %s %s", channel, status, detail)
		}
	}
}

func TestReportDeliveryBlocksPaidEgressBeforeDatabase(t *testing.T) {
	t.Setenv("PAID_EGRESS_ENABLED", "false")
	for _, channel := range []string{"email", "whatsapp"} {
		status, detail := deliverReport(t.Context(), nil, "unused", "unused", "fixture", channel, []string{"unused"}, "Fixture", reportData{}, nil, "", "")
		if status != "failed" || detail != paidEgressUnavailableMessage {
			t.Errorf("paid gate bypassed for %s", channel)
		}
	}
}

func TestReportLinkRevokedAcrossCompanyRestriction(t *testing.T) {
	for _, restriction := range []string{"blocked", "archived", "deleted"} {
		t.Run(restriction, func(t *testing.T) {
			f := newTenantGuestFixture(t)
			var schedule, run string
			f.row(t, `INSERT INTO report_schedules(company_id,name,report_type,channel,frequency) VALUES($1,'Fixture','summary','email','daily') RETURNING id`, &schedule, f.companies[0])
			f.row(t, `INSERT INTO report_runs(company_id,schedule_id,idempotency_key,status,format,filename,artifact) VALUES($1,$2,'fixture','sent','summary','report.txt',$3) RETURNING id`, &run, f.companies[0], schedule, []byte("private report fixture"))
			expires := strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
			link := fmt.Sprintf("/api/v1/public/reports/%s?expires=%s&epoch=0&token=%s", run, expires, reportArtifactToken(f.a.jwtSecret, run, expires, 0))
			w := f.call("GET", link, "", "", "")
			tenantGuestStatus(t, w, 200)
			if w.Header().Get("Cache-Control") != "private, no-store" {
				t.Error("report download can be cached after revocation")
			}
			if restriction == "deleted" {
				f.exec(t, `UPDATE companies SET deleted_at=now() WHERE id=$1`, f.companies[0])
			} else {
				f.exec(t, `UPDATE companies SET status=$2 WHERE id=$1`, f.companies[0], restriction)
			}
			w = f.call("GET", link, "", "", "")
			if w.Code == 200 || strings.Contains(w.Body.String(), "private report fixture") {
				t.Error("restricted company report leaked")
			}
			f.exec(t, `UPDATE companies SET status='active',deleted_at=NULL WHERE id=$1`, f.companies[0])
			w = f.call("GET", link, "", "", "")
			if w.Code == 200 {
				t.Error("old report link revived after reactivation")
			}
			w = f.call("GET", strings.Replace(link, "epoch=0", "epoch=1", 1), "", "", "")
			tenantGuestStatus(t, w, 403)
			fresh := fmt.Sprintf("/api/v1/public/reports/%s?expires=%s&epoch=1&token=%s", run, expires, reportArtifactToken(f.a.jwtSecret, run, expires, 1))
			tenantGuestStatus(t, f.call("GET", fresh, "", "", ""), 200)
			tenantGuestStatus(t, f.call("GET", strings.Replace(fresh, "epoch=1&", "", 1), "", "", ""), 403)
		})
	}
}

func TestReportWebhookRejectsRedirectToPrivateAddress(t *testing.T) {
	a, _, company := authFixture(t)
	t.Setenv("INTEGRATION_ENCRYPTION_KEY", "isolated-encryption-fixture")
	fixture := &reportRedirectFixture{}
	original := reportWebhookClient
	client := *original
	client.Transport = fixture
	reportWebhookClient = &client
	t.Cleanup(func() { reportWebhookClient = original })
	if _, err := a.db.Exec(t.Context(), `CREATE TABLE webhook_endpoints(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,url text,encrypted_secret bytea,status text)`); err != nil {
		t.Fatal(err)
	}
	encrypted, err := encryptIntegrationSecret(integrationEncryptionKey("fixture"), []byte("fixture-webhook-secret"))
	if err != nil {
		t.Fatal(err)
	}
	var endpoint string
	if err = a.db.QueryRow(t.Context(), `INSERT INTO webhook_endpoints(company_id,url,encrypted_secret,status) VALUES($1,'https://93.184.216.34/fixture',$2,'active') RETURNING id`, company, encrypted).Scan(&endpoint); err != nil {
		t.Fatal(err)
	}
	status, _ := deliverReport(t.Context(), a.db, company, "fixture-run", "fixture", "webhook", []string{endpoint}, "Fixture", reportData{}, nil, "", "")
	if fixture.initial != 1 || fixture.private != 0 || status != "failed" {
		t.Fatalf("initial=%d private=%d status=%s", fixture.initial, fixture.private, status)
	}
}
