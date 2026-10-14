package httpapi

import (
	"context"
	"fmt"
	"os"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Explicit opt-in only: this fixture is independent of the golden dataset.
func TestSummaryPerformance(t *testing.T) {
	if os.Getenv("ANALYTICS_PERF") != "1" {
		t.Skip("set ANALYTICS_PERF=1 and isolated TEST_DATABASE_URL")
	}
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Fatal("isolated TEST_DATABASE_URL required")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 12
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var tenant, branch string
	if err = db.QueryRow(t.Context(), `INSERT INTO companies(name,slug,timezone) VALUES('Analytics performance','summary-perf-'||gen_random_uuid()::text,'UTC') RETURNING id`).Scan(&tenant); err != nil {
		t.Fatal(err)
	}
	defer func() {
		for _, table := range []string{"visits", "customers", "branches", "companies"} {
			column := "company_id"
			if table == "companies" {
				column = "id"
			}
			if _, err := db.Exec(context.Background(), "DELETE FROM "+table+" WHERE "+column+"=$1", tenant); err != nil {
				t.Errorf("cleanup %s: %v", table, err)
			}
		}
	}()
	if err = db.QueryRow(t.Context(), `INSERT INTO branches(company_id,name,address) VALUES($1,'Performance','Fixture') RETURNING id`, tenant).Scan(&branch); err != nil {
		t.Fatal(err)
	}
	asOf := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	if _, err = db.Exec(t.Context(), `INSERT INTO customers(company_id,first_name,phone,created_at) SELECT $1,'Performance','+7800'||lpad(n::text,7,'0'),$2::timestamptz-interval '60 days' FROM generate_series(1,10000) n`, tenant, asOf); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(t.Context(), `INSERT INTO visits(company_id,branch_id,customer_id,created_at)
 SELECT $1,$2,c.id,$3::timestamptz-interval '59 days'+((n*104729+c.rn*7919)%5097600)*interval '1 second'
 FROM (SELECT id,row_number() OVER(ORDER BY id) rn FROM customers WHERE company_id=$1) c CROSS JOIN generate_series(1,10) n`, tenant, branch, asOf); err != nil {
		t.Fatal(err)
	}
	period, err := resolveSummaryRange(asOf, time.UTC, "month", "", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"visits", "customers", "branches"} {
		if _, err = db.Exec(t.Context(), "ANALYZE "+table); err != nil {
			t.Fatal(err)
		}
	}
	run := func() error {
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		tx, err := db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			return err
		}
		defer tx.Rollback(ctx)
		out, err := readAnalyticsSummary(ctx, tx, tenant, "", period, asOf, true)
		if err != nil {
			return err
		}
		var sum int64
		for _, day := range out.Series {
			sum += day.Visits
		}
		if float64(sum) != *out.Metrics.Visits.Value {
			return fmt.Errorf("series/total mismatch")
		}
		return tx.Commit(ctx)
	}
	if err = run(); err != nil {
		t.Fatal(err)
	}
	const concurrency = 10
	const perReader = 10
	durations := make(chan time.Duration, concurrency*perReader)
	failures := make(chan error, concurrency*perReader)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			for j := 0; j < perReader; j++ {
				began := time.Now()
				err := run()
				durations <- time.Since(began)
				if err != nil {
					failures <- err
				}
			}
		}()
	}
	close(start)
	wg.Wait()
	close(durations)
	close(failures)
	for err := range failures {
		t.Error(err)
	}
	samples := make([]time.Duration, 0, concurrency*perReader)
	for d := range durations {
		samples = append(samples, d)
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i] < samples[j] })
	p95 := samples[(95*len(samples)+99)/100-1]
	t.Logf("100000 visits / 10000 customers / %d concurrent readers / %d requests: p50=%s p95=%s max=%s; aspirational p95<=500ms met=%t (DB/read module, excludes HTTP middleware)", concurrency, len(samples), samples[len(samples)/2], p95, samples[len(samples)-1], p95 <= 500*time.Millisecond)
	if os.Getenv("ANALYTICS_PERF_ENFORCE") == "1" && p95 > 500*time.Millisecond {
		t.Errorf("p95 %s exceeds explicitly enforced 500ms budget", p95)
	}
	rows, err := db.Query(t.Context(), "EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) "+summaryVisitsSQL, tenant, period.PreviousStart, period.Start, period.End, asOf, "", "UTC")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var line string
		if err = rows.Scan(&line); err != nil {
			t.Fatal(err)
		}
		t.Log(line)
	}
	if err = rows.Err(); err != nil {
		t.Fatal(err)
	}
}
