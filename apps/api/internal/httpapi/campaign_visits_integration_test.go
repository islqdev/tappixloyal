package httpapi

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestCampaignVisitSummary(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated TEST_DATABASE_URL")
	}
	conn, err := pgx.Connect(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())
	tx, err := conn.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	// Session-local tables exercise the production query without changing a schema.
	_, err = tx.Exec(t.Context(), `
 CREATE TEMP TABLE marketing_campaigns(id text, company_id text) ON COMMIT DROP;
 CREATE TEMP TABLE customers(id text, company_id text) ON COMMIT DROP;
 CREATE TEMP TABLE branches(id text, company_id text) ON COMMIT DROP;
 CREATE TEMP TABLE campaign_recipients(campaign_id text,company_id text,customer_id text,experiment_group text,status text,sent_at timestamptz) ON COMMIT DROP;
 CREATE TEMP TABLE visits(company_id text,customer_id text,branch_id text,created_at timestamptz,reversed_at timestamptz) ON COMMIT DROP;
 INSERT INTO marketing_campaigns VALUES('news','ours'),('foreign','other'),('draft','ours');
 INSERT INTO branches VALUES('cafe','ours'),('foreign-cafe','other');
 INSERT INTO customers VALUES('a','ours'),('b','ours'),('c','ours'),('failed','ours'),('control','ours'),('outsider','other');
 INSERT INTO campaign_recipients VALUES
 ('news','ours','a','treatment','sent','2026-01-01T12:00Z'),
 ('news','ours','b','treatment','sent','2026-01-01T12:00Z'),
 ('news','ours','c','treatment','sent','2026-01-01T12:00Z'),
 ('news','ours','failed','treatment','failed','2026-01-01T12:00Z'),
 ('news','ours','control','holdout','held_out','2026-01-01T12:00Z'),
 ('news','ours','outsider','treatment','sent','2026-01-01T12:00Z'),
 ('foreign','other','outsider','treatment','sent','2026-01-01T12:00Z');
 INSERT INTO visits VALUES
 ('ours','a','cafe','2026-01-01T12:00Z',NULL),
 ('ours','a','cafe','2026-01-02T12:00Z',NULL),
 ('ours','b','cafe','2026-01-01T11:59:59Z',NULL),
 ('ours','b','cafe','2026-01-08T12:00Z',NULL),
 ('ours','c','cafe','2026-01-03T12:00Z','2026-01-04T12:00Z'),
 ('ours','c','foreign-cafe','2026-01-03T12:00Z',NULL),
 ('ours','failed','cafe','2026-01-03T12:00Z',NULL),
 ('ours','control','cafe','2026-01-03T12:00Z',NULL),
 ('ours','outsider','cafe','2026-01-03T12:00Z',NULL),
 ('other','outsider','foreign-cafe','2026-01-03T12:00Z',NULL);`)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, company, campaign        string
		days, accepted, guests, visits int
	}{
		{"unique guests and valid visits only", "ours", "news", 7, 3, 1, 2},
		{"longer observation includes later visit", "ours", "news", 14, 3, 2, 3},
		{"foreign campaign hidden", "ours", "foreign", 7, 0, 0, 0},
		{"empty is not a successful send", "ours", "draft", 7, 0, 0, 0},
		{"other tenant isolated", "other", "foreign", 7, 1, 1, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var accepted, guests, visits int
			if err := tx.QueryRow(t.Context(), campaignVisitsSQL, tc.company, tc.campaign, tc.days).Scan(&accepted, &guests, &visits); err != nil {
				t.Fatal(err)
			}
			if accepted != tc.accepted || guests != tc.guests || visits != tc.visits {
				t.Fatalf("got accepted=%d guests=%d visits=%d, want %d/%d/%d", accepted, guests, visits, tc.accepted, tc.guests, tc.visits)
			}
		})
	}
}
