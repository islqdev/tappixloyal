package httpapi

import (
	"bytes"
	"context"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func quotaUpload(t *testing.T, f *tenantGuestFixture, token string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	m := multipart.NewWriter(&body)
	p, err := m.CreateFormFile("file", "test.pdf")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = p.Write([]byte("%PDF-1.4\n" + strings.Repeat("x", 100))); err != nil {
		t.Fatal(err)
	}
	if err = m.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/v1/upload", &body)
	r.Header.Set("Content-Type", m.FormDataContentType())
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	return w
}

func TestUploadConcurrentQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("UPLOAD_COMPANY_MAX_BYTES", "150")
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	start := make(chan struct{})
	results := make(chan int, 2)
	for range 2 {
		go func() { <-start; results <- quotaUpload(t, f, token).Code }()
	}
	close(start)
	success := 0
	for range 2 {
		code := <-results
		if code == 201 {
			success++
		} else if code != 413 && code != 429 {
			t.Errorf("unexpected status %d", code)
		}
	}
	if success != 1 {
		t.Fatalf("accepted %d uploads", success)
	}
	var size int
	if err := f.a.db.QueryRow(t.Context(), `SELECT coalesce(sum(size_bytes),0) FROM files WHERE company_id=$1`, f.companies[0]).Scan(&size); err != nil || size != 109 {
		t.Fatalf("size=%d err=%v", size, err)
	}
}

func TestUploadDeleteQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("UPLOAD_COMPANY_MAX_FILES", "1")
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	tenantGuestStatus(t, quotaUpload(t, f, token), 201)
	var id, storage string
	if err := f.a.db.QueryRow(t.Context(), `SELECT id,storage_name FROM files WHERE company_id=$1`, f.companies[0]).Scan(&id, &storage); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(os.Getenv("UPLOAD_DIR"), storage)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "block"), []byte("synthetic fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	tenantGuestStatus(t, f.call("DELETE", "/api/v1/files/"+id, token, "", ""), 500)
	tenantGuestStatus(t, quotaUpload(t, f, token), 413)
	var deletedAt time.Time
	var pending bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT deleted_at,physically_deleted_at IS NULL FROM files WHERE company_id=$1 AND id=$2 AND storage_name=$3 AND size_bytes=109`, f.companies[0], id, storage).Scan(&deletedAt, &pending); err != nil || !pending {
		t.Fatalf("cleanup failure must retain metadata and quota: pending=%v err=%v", pending, err)
	}
	tenantGuestStatus(t, f.call("GET", "/api/v1/public/files/"+id, token, "", ""), 404)
	otherToken := f.token(t, f.owners[1], f.companies[1], "company_owner", nil)
	tenantGuestStatus(t, f.call("DELETE", "/api/v1/files/"+id, otherToken, "", ""), 404)
	for _, limit := range []struct{ name, value string }{
		{"UPLOAD_COMPANY_MAX_BYTES", "150"},
		{"UPLOAD_TOTAL_MAX_BYTES", "150"},
		{"UPLOAD_TOTAL_MAX_FILES", "1"},
	} {
		t.Run(limit.name, func(t *testing.T) {
			t.Setenv("UPLOAD_COMPANY_MAX_FILES", "1000")
			t.Setenv(limit.name, limit.value)
			tenantGuestStatus(t, quotaUpload(t, f, token), 413)
			if strings.HasPrefix(limit.name, "UPLOAD_TOTAL_") {
				tenantGuestStatus(t, quotaUpload(t, f, otherToken), 413)
			}
		})
	}
	if err := os.Remove(filepath.Join(path, "block")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	tenantGuestStatus(t, f.call("DELETE", "/api/v1/files/"+id, token, "", ""), 200)
	tenantGuestStatus(t, f.call("DELETE", "/api/v1/files/"+id, token, "", ""), 200)
	var metadataPreserved bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT physically_deleted_at IS NOT NULL AND deleted_at=$4 AND size_bytes=109 FROM files WHERE company_id=$1 AND id=$2 AND storage_name=$3`, f.companies[0], id, storage, deletedAt).Scan(&metadataPreserved); err != nil || !metadataPreserved {
		t.Fatalf("cleanup retry must preserve metadata and release quota: %v", err)
	}
	tenantGuestStatus(t, quotaUpload(t, f, token), 201)
}

func TestUploadDeleteCleanupAcknowledgementQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("UPLOAD_COMPANY_MAX_FILES", "1")
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	tenantGuestStatus(t, quotaUpload(t, f, token), 201)
	var id, storage string
	if err := f.a.db.QueryRow(t.Context(), `SELECT id,storage_name FROM files WHERE company_id=$1`, f.companies[0]).Scan(&id, &storage); err != nil {
		t.Fatal(err)
	}
	f.exec(t, `CREATE FUNCTION reject_file_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.physically_deleted_at IS NOT NULL THEN
				RAISE EXCEPTION 'synthetic cleanup acknowledgement failure';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER reject_file_cleanup BEFORE UPDATE ON files FOR EACH ROW EXECUTE FUNCTION reject_file_cleanup()`)
	w := f.call("DELETE", "/api/v1/files/"+id, token, "", "")
	tenantGuestStatus(t, w, 500)
	if strings.Contains(w.Body.String(), storage) || strings.Contains(w.Body.String(), "synthetic") {
		t.Fatal("cleanup acknowledgement error leaked internal details")
	}
	if _, err := os.Stat(filepath.Join(os.Getenv("UPLOAD_DIR"), storage)); !os.IsNotExist(err) {
		t.Fatalf("file was not physically removed: %v", err)
	}
	var pending bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT deleted_at IS NOT NULL AND physically_deleted_at IS NULL AND size_bytes=109 FROM files WHERE company_id=$1 AND id=$2 AND storage_name=$3`, f.companies[0], id, storage).Scan(&pending); err != nil || !pending {
		t.Fatalf("unacknowledged cleanup lost tombstone or quota: %v", err)
	}
	tenantGuestStatus(t, quotaUpload(t, f, token), 413)
	f.exec(t, `DROP TRIGGER reject_file_cleanup ON files`)
	tenantGuestStatus(t, f.call("DELETE", "/api/v1/files/"+id, token, "", ""), 200)
	tenantGuestStatus(t, quotaUpload(t, f, token), 201)
}

func TestFilePhysicalCleanupMigrationPreservesHistoricalQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("UPLOAD_COMPANY_MAX_FILES", "1")
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	tenantGuestStatus(t, quotaUpload(t, f, token), 201)
	var id string
	f.row(t, `SELECT id FROM files WHERE company_id=$1`, &id, f.companies[0])
	// Simulate a pre-migration tombstone whose physical cleanup was never recorded.
	for _, direction := range []string{"down", "up"} {
		sql, err := os.ReadFile("../../migrations/000055_file_physical_cleanup." + direction + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		f.exec(t, string(sql))
		if direction == "down" {
			f.exec(t, `UPDATE files SET deleted_at=now() WHERE id=$1`, id)
		}
	}
	tenantGuestStatus(t, quotaUpload(t, f, token), 413)
	tenantGuestStatus(t, f.call("DELETE", "/api/v1/files/"+id, token, "", ""), 200)
	tenantGuestStatus(t, quotaUpload(t, f, token), 201)
	if _, err := f.a.db.Exec(t.Context(), `UPDATE files SET physically_deleted_at=now() WHERE company_id=$1 AND deleted_at IS NULL`, f.companies[0]); err == nil {
		t.Fatal("schema allowed an active file to bypass disk quota")
	}
}

func TestExportCapacity(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	for _, tenant := range []bool{true, false} {
		tx, err := f.a.db.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if tenant {
			_, err = tx.Exec(t.Context(), `SELECT pg_advisory_xact_lock(73119021,hashtext($1))`, f.companies[0])
		} else {
			_, err = tx.Exec(t.Context(), `SELECT pg_advisory_xact_lock(73119022,0),pg_advisory_xact_lock(73119022,1)`)
		}
		if err != nil {
			tx.Rollback(context.Background())
			t.Fatal(err)
		}
		w := f.call("GET", "/api/v1/customers/export", token, "", "")
		tx.Rollback(context.Background())
		tenantGuestStatus(t, w, 429)
	}
	tenantGuestStatus(t, f.call("GET", "/api/v1/customers/export", token, "", ""), 200)
}

func TestReportQueueQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("REPORT_COMPANY_QUEUE_LIMIT", "1")
	t.Setenv("REPORT_TOTAL_QUEUE_LIMIT", "2")
	var schedules [3]string
	for i := range schedules {
		f.row(t, `INSERT INTO report_schedules(company_id,name,report_type,channel,frequency) VALUES($1,'Fixture','owner_summary','email','daily') RETURNING id`, &schedules[i], f.companies[i])
	}
	first, err := queueReportRun(t.Context(), f.a.db, f.companies[0], schedules[0], "one")
	if err != nil {
		t.Fatal(err)
	}
	// Idempotent retry succeeds even at capacity.
	again, err := queueReportRun(t.Context(), f.a.db, f.companies[0], schedules[0], "one")
	if err != nil || first != again {
		t.Fatalf("idempotency failed: %v", err)
	}
	if _, err = queueReportRun(t.Context(), f.a.db, f.companies[0], schedules[0], "two"); err == nil {
		t.Fatal("tenant queue overflow accepted")
	}
	if _, err = queueReportRun(t.Context(), f.a.db, f.companies[1], schedules[1], "one"); err != nil {
		t.Fatal(err)
	}
	if _, err = queueReportRun(t.Context(), f.a.db, f.companies[2], schedules[2], "one"); err == nil {
		t.Fatal("global queue overflow accepted")
	}
	f.exec(t, `UPDATE report_runs SET status='sent' WHERE id=$1`, first)
	if _, err = queueReportRun(t.Context(), f.a.db, f.companies[2], schedules[2], "one"); err != nil {
		t.Fatal(err)
	}
}

func TestReportConcurrentQueueQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("REPORT_COMPANY_QUEUE_LIMIT", "1")
	var schedule string
	f.row(t, `INSERT INTO report_schedules(company_id,name,report_type,channel,frequency,next_run_at) VALUES($1,'Fixture','owner_summary','email','daily',now()-interval '1 minute') RETURNING id`, &schedule, f.companies[0])
	start := make(chan struct{})
	results := make(chan error, 2)
	for i := range 2 {
		go func() {
			<-start
			_, err := queueReportRun(t.Context(), f.a.db, f.companies[0], schedule, fmt.Sprint(i))
			results <- err
		}()
	}
	close(start)
	success := 0
	for range 2 {
		if err := <-results; err == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("accepted %d jobs", success)
	}
	f.exec(t, `UPDATE report_runs SET status='processing' WHERE company_id=$1`, f.companies[0])
	if _, err := queueReportRun(t.Context(), f.a.db, f.companies[0], schedule, "extra"); err == nil {
		t.Fatal("processing jobs must consume capacity")
	}
	processDueReportSchedules(t.Context(), f.a.db)
	var stillDue bool
	if err := f.a.db.QueryRow(t.Context(), `SELECT next_run_at<now() FROM report_schedules WHERE id=$1`, schedule).Scan(&stillDue); err != nil || !stillDue {
		t.Fatalf("full queue advanced schedule: %v", err)
	}
}

func TestReportRecipientLimit(t *testing.T) {
	in := reportScheduleInput{Name: "Fixture", Channel: "email", Frequency: "daily", Format: "summary", Recipients: make([]string, 21)}
	for i := range in.Recipients {
		in.Recipients[i] = "fixture@example.test"
	}
	if validateReportInput(&in) == "" {
		t.Fatal("unbounded recipient fanout accepted")
	}
	t.Setenv("PAID_EGRESS_ENABLED", "false")
	status, message := deliverReport(t.Context(), nil, "", "", "", "email", in.Recipients, "fixture", reportData{}, nil, "", "")
	if status != "failed" || !strings.Contains(message, "20") {
		t.Fatalf("legacy report fanout not rejected: %s %s", status, message)
	}
	in.Recipients = in.Recipients[:20]
	if message := validateReportInput(&in); message != "" {
		t.Fatal(message)
	}
}

func TestCampaignConcurrentClaim(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("PAID_EGRESS_ENABLED", "false")
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	var id string
	f.row(t, `INSERT INTO marketing_campaigns(company_id,name,subject,body,segment) VALUES($1,'Fixture','Fixture','Fixture','all') RETURNING id`, &id, f.companies[0])
	tx, err := f.a.db.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(t.Context(), `SELECT id FROM marketing_campaigns WHERE id=$1 FOR UPDATE`, id); err != nil {
		t.Fatal(err)
	}
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- f.call("POST", fmt.Sprintf("/api/v1/campaigns/%s/send", id), token, "", "") }()
	}
	deadline := time.Now().Add(5 * time.Second)
	waiters := 0
	for time.Now().Before(deadline) {
		if err = f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%UPDATE marketing_campaigns SET status=%'`).Scan(&waiters); err != nil {
			t.Fatal(err)
		}
		if waiters == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	tx.Rollback(context.Background())
	a, b := <-results, <-results
	if waiters != 2 {
		t.Fatalf("failed to synchronize: %d; statuses %d/%d", waiters, a.Code, b.Code)
	}
	if !((a.Code == http.StatusAccepted && b.Code == 409) || (a.Code == 409 && b.Code == http.StatusAccepted)) {
		t.Fatalf("concurrent statuses %d/%d: %s %s", a.Code, b.Code, a.Body.String(), b.Body.String())
	}
}

func TestUploadAggregateQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("UPLOAD_COMPANY_MAX_BYTES", "150")
	t.Setenv("UPLOAD_TOTAL_MAX_BYTES", "250")
	tokens := [2]string{f.token(t, f.owners[0], f.companies[0], "company_owner", nil), f.token(t, f.owners[1], f.companies[1], "company_owner", nil)}
	tenantGuestStatus(t, quotaUpload(t, f, tokens[0]), 201)
	tenantGuestStatus(t, quotaUpload(t, f, tokens[0]), 413)
	tenantGuestStatus(t, quotaUpload(t, f, tokens[1]), 201)
	t.Setenv("UPLOAD_COMPANY_MAX_BYTES", "1000")
	tenantGuestStatus(t, quotaUpload(t, f, tokens[0]), 413)
	entries, err := os.ReadDir(os.Getenv("UPLOAD_DIR"))
	if err != nil || len(entries) != 2 {
		t.Fatalf("disk entries=%d err=%v", len(entries), err)
	}
}

func TestUploadCountQuota(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("UPLOAD_COMPANY_MAX_FILES", "1")
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	tenantGuestStatus(t, quotaUpload(t, f, token), 201)
	tenantGuestStatus(t, quotaUpload(t, f, token), 413)
}

func TestExportRowLimit(t *testing.T) {
	f := newTenantGuestFixture(t)
	t.Setenv("EXPORT_MAX_ROWS", "1")
	f.exec(t, `INSERT INTO customers(company_id,first_name,phone) VALUES($1,'Second','+77009999991')`, f.companies[0])
	token := f.token(t, f.owners[0], f.companies[0], "company_owner", nil)
	w := f.call("GET", "/api/v1/customers/export", token, "", "")
	tenantGuestStatus(t, w, 413)
	if strings.Contains(w.Header().Get("Content-Type"), "csv") {
		t.Fatal("partial CSV returned on overflow")
	}
	tenantGuestStatus(t, f.call("GET", "/api/v1/customers/export?search=Second", token, "", ""), 200)
}
