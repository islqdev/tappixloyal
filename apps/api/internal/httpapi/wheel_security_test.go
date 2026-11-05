package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestWheelSecurityConcurrentLimit(t *testing.T) {
	f := newTenantGuestFixture(t)
	token := f.token(t, f.customers[0], f.companies[0], "customer", nil)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	gate, err := f.a.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer gate.Rollback(context.Background())
	if _, err = gate.Exec(ctx, "LOCK TABLE customer_wheel_spins IN SHARE MODE"); err != nil {
		t.Fatal(err)
	}
	results := make(chan int, 2)
	for range 2 {
		go func() {
			r := httptest.NewRequest(http.MethodPost, "/api/v1/customer/wheel/spin", strings.NewReader("{}")).WithContext(ctx)
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			f.h.ServeHTTP(w, r)
			results <- w.Code
		}()
	}
	// Hold the first write until both requests reach a database lock. This
	// exercises the race even if a zero-point prize performs no balance UPDATE.
	for {
		var waiting int
		err = f.a.db.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock'`).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
		if waiting == 2 {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("concurrent requests did not reach the database gate")
		case <-time.After(10 * time.Millisecond):
		}
	}
	if err = gate.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	statuses := map[int]int{}
	for range 2 {
		select {
		case code := <-results:
			statuses[code]++
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	if statuses[200] != 1 || statuses[409] != 1 {
		t.Fatalf("want one award and one rejection, got %v", statuses)
	}
	var count, points, balance, credited int
	if err = f.a.db.QueryRow(ctx, `SELECT count(*),coalesce(sum(prize_value),0)::int FROM customer_wheel_spins WHERE company_id=$1 AND customer_id=$2`, f.companies[0], f.customers[0]).Scan(&count, &points); err != nil {
		t.Fatal(err)
	}
	if err = f.a.db.QueryRow(ctx, `SELECT total_points FROM customers WHERE id=$1`, f.customers[0]).Scan(&balance); err != nil {
		t.Fatal(err)
	}
	if err = f.a.db.QueryRow(ctx, `SELECT coalesce(sum(amount),0)::int FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2`, f.companies[0], f.customers[0]).Scan(&credited); err != nil {
		t.Fatal(err)
	}
	if count != 1 || balance != 111+points || credited != balance {
		t.Fatalf("spins=%d prize=%d balance=%d ledger=%d", count, points, balance, credited)
	}
	tenantGuestStatus(t, f.call("POST", "/api/v1/customer/wheel/spin", token, "", "{}"), 409)
	f.exec(t, `UPDATE customer_wheel_spins SET created_at=now()-interval '8 days' WHERE customer_id=$1`, f.customers[0])
	tenantGuestStatus(t, f.call("POST", "/api/v1/customer/wheel/spin", token, "", "{}"), 200)
}
