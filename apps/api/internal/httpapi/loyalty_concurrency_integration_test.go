package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type loyaltyFixture struct {
	api                                 *api
	db                                  *pgxpool.Pool
	company, branch, actor, customer    string
	definition, reward, applicationName string
}

// Opt in with a disposable Postgres DSN whose role has CREATEDB. Each fixture
// migrates a fresh database, preserving real constraints and independent sessions.
// No shared tables, application credentials, Redis, or provider workers are used.
func newLoyaltyFixture(t *testing.T) *loyaltyFixture {
	t.Helper()
	dsn := os.Getenv("LOYALTY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable LOYALTY_TEST_DATABASE_URL with CREATEDB")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	admin, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	name := "loyalty_test_" + strings.ToLower(rand.Text())
	quoted := pgx.Identifier{name}.Sanitize()
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+quoted+" TEMPLATE template0"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanup, stop := context.WithTimeout(context.Background(), 15*time.Second)
		defer stop()
		if _, err := admin.Exec(cleanup, "DROP DATABASE "+quoted); err != nil {
			t.Errorf("drop disposable database %s: %v", name, err)
		}
	})
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.Database = name
	cfg.ConnConfig.RuntimeParams["application_name"] = name
	cfg.ConnConfig.RuntimeParams["statement_timeout"] = "15000"
	cfg.MaxConns = 12
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("find migrations: %v (%d files)", err, len(files))
	}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(ctx, string(raw)); err != nil {
			t.Fatalf("migration %s: %v", filepath.Base(file), err)
		}
	}
	f := &loyaltyFixture{api: &api{db: db}, db: db, applicationName: name}
	f.row(t, `INSERT INTO companies(name,slug) VALUES('Loyalty regression',$1) RETURNING id`, []any{name}, &f.company)
	f.row(t, `INSERT INTO branches(company_id,name,address) VALUES($1,'Fixture','Test') RETURNING id`, []any{f.company}, &f.branch)
	f.row(t, `INSERT INTO users(company_id,branch_id,first_name,email,password_hash,role) VALUES($1,$2,'Fixture','loyalty@example.test','unused','company_owner') RETURNING id`, []any{f.company, f.branch}, &f.actor)
	f.row(t, `INSERT INTO customers(company_id,first_name,phone) VALUES($1,'Fixture','+77000000000') RETURNING id`, []any{f.company}, &f.customer)
	f.row(t, `INSERT INTO reward_definitions(company_id,name,inventory_total) VALUES($1,'Fixture gift',10) RETURNING id`, []any{f.company}, &f.definition)
	f.row(t, `INSERT INTO customer_rewards(company_id,customer_id,name) VALUES($1,$2,'Fixture redemption') RETURNING id`, []any{f.company, f.customer}, &f.reward)
	return f
}

func (f *loyaltyFixture) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := f.db.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func (f *loyaltyFixture) row(t *testing.T, sql string, args []any, dest ...any) {
	t.Helper()
	if err := f.db.QueryRow(t.Context(), sql, args...).Scan(dest...); err != nil {
		t.Fatal(err)
	}
}

func (f *loyaltyFixture) call(ctx context.Context, operation, key string) *httptest.ResponseRecorder {
	if operation == "credit" || operation == "debit" {
		return f.bonusCall(ctx, operation, 10, key)
	}
	if operation == "visit" {
		return f.visitCall(ctx, key, nil)
	}
	body := map[string]any{"branchId": f.branch, "idempotencyKey": key}
	handler, method, path := f.api.redeemReward, http.MethodPost, "/api/v1/rewards/"+f.reward+"/redeem"
	if operation == "patch" {
		handler, method, path = f.api.updateReward, http.MethodPatch, "/api/v1/rewards/"+f.reward
		body["status"] = "redeemed"
	}
	raw, _ := json.Marshal(body)
	r := httptest.NewRequest(method, path, strings.NewReader(string(raw)))
	r.SetPathValue("id", f.reward)
	r = r.WithContext(context.WithValue(ctx, identityKey, tokenClaims{Subject: f.actor, CompanyID: f.company, Role: "company_owner"}))
	w := httptest.NewRecorder()
	handler(w, r)
	return w
}

func (f *loyaltyFixture) visitCall(ctx context.Context, key string, changes map[string]any) *httptest.ResponseRecorder {
	body := map[string]any{"customerId": f.customer, "branchId": f.branch}
	if key != "" {
		body["idempotencyKey"] = key
	}
	for field, value := range changes {
		body[field] = value
	}
	raw, _ := json.Marshal(body)
	r := httptest.NewRequest(http.MethodPost, "/api/v1/visits", strings.NewReader(string(raw)))
	r = r.WithContext(context.WithValue(ctx, identityKey, tokenClaims{Subject: f.actor, CompanyID: f.company, Role: "company_owner"}))
	w := httptest.NewRecorder()
	f.api.createVisit(w, r)
	return w
}

func (f *loyaltyFixture) bonusCall(ctx context.Context, operation string, amount int, key string) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(bonusInput{Operation: operation, Amount: amount, Description: "Fixture adjustment", BranchID: f.branch, IdempotencyKey: key})
	r := httptest.NewRequest(http.MethodPost, "/api/v1/customers/"+f.customer+"/bonus", strings.NewReader(string(raw)))
	r.SetPathValue("id", f.customer)
	r = r.WithContext(context.WithValue(ctx, identityKey, tokenClaims{Subject: f.actor, CompanyID: f.company, Role: "company_owner"}))
	w := httptest.NewRecorder()
	f.api.customerBonus(w, r)
	return w
}

// Hold the mutation's row until every caller is actually blocked in Postgres.
// A goroutine start barrier alone can accidentally test sequential requests.
func (f *loyaltyFixture) concurrent(t *testing.T, lockSQL string, id string, operations, keys []string) []*httptest.ResponseRecorder {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	tx, err := f.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err := tx.Exec(ctx, lockSQL, id); err != nil {
		t.Fatal(err)
	}
	results := make([]*httptest.ResponseRecorder, len(operations))
	var workers sync.WaitGroup
	for i := range operations {
		workers.Add(1)
		go func() {
			defer workers.Done()
			results[i] = f.call(ctx, operations[i], keys[i])
		}()
	}
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.NewTimer(8 * time.Second)
	defer deadline.Stop()
	waiting := 0
wait:
	for {
		err = f.db.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE%'`, f.applicationName).Scan(&waiting)
		if err != nil || waiting == len(operations) {
			break
		}
		select {
		case <-ticker.C:
		case <-deadline.C:
			break wait
		case <-ctx.Done():
			break wait
		}
	}
	// Release and join even on failure, so cleanup cannot race active handlers.
	_ = tx.Rollback(context.Background())
	workers.Wait()
	if err != nil || waiting != len(operations) {
		t.Fatalf("expected %d blocked Postgres sessions, got %d: %v", len(operations), waiting, err)
	}
	return results
}

func loyaltyResponse(t *testing.T, w *httptest.ResponseRecorder, status int, code string) map[string]any {
	t.Helper()
	if w.Code != status {
		t.Fatalf("response %d, want %d: %s", w.Code, status, w.Body.String())
	}
	var body struct {
		Data  map[string]any        `json:"data"`
		Error struct{ Code string } `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if code != "" && body.Error.Code != code {
		t.Fatalf("error code %q, want %q: %s", body.Error.Code, code, w.Body.String())
	}
	return body.Data
}

func (f *loyaltyFixture) assertRedemption(t *testing.T, redeemed bool) {
	t.Helper()
	var status string
	var stamped bool
	var transactions, events, jobs int
	f.row(t, `SELECT status,redeemed_at IS NOT NULL AND redeemed_by=$2 FROM customer_rewards WHERE id=$1`, []any{f.reward, f.actor}, &status, &stamped)
	f.row(t, `SELECT count(*) FROM reward_transactions WHERE reward_id=$1 AND operation='redeemed'`, []any{f.reward}, &transactions)
	f.row(t, `SELECT count(*) FROM customer_events WHERE company_id=$1 AND event_type='reward.redeemed' AND properties->>'rewardId'=$2`, []any{f.company, f.reward}, &events)
	f.row(t, `SELECT count(*) FROM integration_jobs j JOIN customer_events e ON j.idempotency_key='analytics:event:'||e.id::text WHERE e.company_id=$1 AND e.event_type='reward.redeemed'`, []any{f.company}, &jobs)
	want, wantStatus := 0, "available"
	if redeemed {
		want, wantStatus = 1, "redeemed"
	}
	if status != wantStatus || stamped != redeemed || transactions != want || events != want || jobs != want {
		t.Fatalf("redemption status=%s stamped=%v transactions=%d events=%d jobs=%d; want %s/%v/%d", status, stamped, transactions, events, jobs, wantStatus, redeemed, want)
	}
}

func TestLoyaltyPostgresConcurrentRedemption(t *testing.T) {
	for _, operations := range [][]string{{"post", "post"}, {"patch", "patch"}, {"post", "patch"}} {
		for _, sameKey := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s_%s/same_key_%v", operations[0], operations[1], sameKey), func(t *testing.T) {
				f := newLoyaltyFixture(t)
				keys := []string{"redemption", "redemption"}
				if !sameKey {
					keys[1] = "different-redemption"
				}
				results := f.concurrent(t, `SELECT id FROM customer_rewards WHERE id=$1 FOR UPDATE`, f.reward, operations, keys)
				succeeded, replays := 0, 0
				for _, w := range results {
					if w.Code == http.StatusOK || sameKey {
						data := loyaltyResponse(t, w, http.StatusOK, "")
						if data["status"] != "redeemed" {
							t.Fatalf("redemption returned %v", data)
						}
						succeeded++
						if data["idempotentReplay"] == true {
							replays++
						}
					} else {
						loyaltyResponse(t, w, http.StatusConflict, "REWARD_INVALID_TRANSITION")
					}
				}
				if (sameKey && (succeeded != 2 || replays != 1)) || (!sameKey && (succeeded != 1 || replays != 0)) {
					t.Fatalf("successes=%d replays=%d", succeeded, replays)
				}
				if sameKey {
					data := loyaltyResponse(t, f.call(t.Context(), operations[0], keys[0]), http.StatusOK, "")
					if data["idempotentReplay"] != true {
						t.Fatalf("sequential retry did not replay: %v", data)
					}
				}
				loyaltyResponse(t, f.call(t.Context(), "post", ""), http.StatusConflict, "REWARD_INVALID_TRANSITION")
				f.assertRedemption(t, true)
			})
		}
	}
}

func TestLoyaltyPostgresExpiredRedemption(t *testing.T) {
	for _, operation := range []string{"post", "patch"} {
		t.Run(operation, func(t *testing.T) {
			f := newLoyaltyFixture(t)
			f.exec(t, `UPDATE customer_rewards SET expires_at=now()-interval '1 minute' WHERE id=$1`, f.reward)
			for range 2 {
				loyaltyResponse(t, f.call(t.Context(), operation, "expired-retry"), http.StatusConflict, "REWARD_INVALID_TRANSITION")
			}
			f.assertRedemption(t, false)
		})
	}
}

func (f *loyaltyFixture) prepareVisits(t *testing.T, points, previous int) {
	t.Helper()
	f.exec(t, `UPDATE customers SET total_visits=$2 WHERE id=$1`, f.customer, previous)
	f.exec(t, `INSERT INTO visits(company_id,branch_id,customer_id,employee_id,created_at) SELECT $1,$2,$3,$4,now()-n*interval '10 minutes' FROM generate_series(1,$5::integer) n`, f.company, f.branch, f.customer, f.actor, previous)
	f.exec(t, `INSERT INTO loyalty_rules(company_id,name,event_type,actions) VALUES($1,'Fixture points','visit_created',jsonb_build_object('amount',$2::integer))`, f.company, points)
	f.exec(t, `INSERT INTO reward_rules(company_id,definition_id,event_type,threshold,progress_mode) VALUES($1,$2,'visit_created',2,'repeat')`, f.company, f.definition)
}

func (f *loyaltyFixture) assertVisits(t *testing.T, visits, points, credits, rewards int) {
	t.Helper()
	var totalVisits, totalPoints, visitRows, ledgerRows, lots, issued, rewardRows, rewardTransactions, events, jobs int
	f.row(t, `SELECT total_visits,total_points FROM customers WHERE id=$1`, []any{f.customer}, &totalVisits, &totalPoints)
	f.row(t, `SELECT count(*) FROM visits WHERE customer_id=$1`, []any{f.customer}, &visitRows)
	f.row(t, `SELECT count(*) FROM bonus_ledger WHERE customer_id=$1`, []any{f.customer}, &ledgerRows)
	f.row(t, `SELECT count(*) FROM bonus_lots WHERE customer_id=$1`, []any{f.customer}, &lots)
	f.row(t, `SELECT inventory_issued FROM reward_definitions WHERE id=$1`, []any{f.definition}, &issued)
	f.row(t, `SELECT count(*) FROM customer_rewards WHERE definition_id=$1`, []any{f.definition}, &rewardRows)
	f.row(t, `SELECT count(*) FROM reward_transactions WHERE customer_id=$1 AND operation='issued'`, []any{f.customer}, &rewardTransactions)
	f.row(t, `SELECT count(*) FROM customer_events WHERE customer_id=$1`, []any{f.customer}, &events)
	f.row(t, `SELECT count(*) FROM integration_jobs WHERE company_id=$1 AND job_type='analytics_projection'`, []any{f.company}, &jobs)
	if totalVisits != visits || totalPoints != points || visitRows != visits || ledgerRows != credits || lots != credits || issued != rewards || rewardRows != rewards || rewardTransactions != rewards || events != jobs {
		t.Fatalf("visits=%d/%d points=%d credits=%d lots=%d inventory=%d rewards=%d issued_transactions=%d events/jobs=%d/%d; want visits=%d points=%d credits=%d rewards=%d", totalVisits, visitRows, totalPoints, ledgerRows, lots, issued, rewardRows, rewardTransactions, events, jobs, visits, points, credits, rewards)
	}
}

func TestLoyaltyPostgresConcurrentVisits(t *testing.T) {
	for _, points := range []int{20, 0} {
		t.Run(fmt.Sprintf("points_%d", points), func(t *testing.T) {
			f := newLoyaltyFixture(t)
			f.prepareVisits(t, points, 1)
			results := f.concurrent(t, `SELECT id FROM customers WHERE id=$1 FOR UPDATE`, f.customer, []string{"visit", "visit", "visit", "visit"}, []string{"", "", "", ""})
			created := 0
			for _, w := range results {
				if w.Code == http.StatusCreated {
					data := loyaltyResponse(t, w, http.StatusCreated, "")
					if data["totalVisits"] != float64(2) || data["balance"] != float64(points) || data["reward"] == "" {
						t.Fatalf("unexpected visit result: %v", data)
					}
					created++
				} else {
					loyaltyResponse(t, w, http.StatusConflict, "DUPLICATE_VISIT")
				}
			}
			if created != 1 {
				t.Fatalf("created %d visits, want 1", created)
			}
			loyaltyResponse(t, f.call(t.Context(), "visit", ""), http.StatusConflict, "DUPLICATE_VISIT")
			credits := 0
			if points > 0 {
				credits = 1
			}
			f.assertVisits(t, 2, points, credits, 1)
			var completed, unlocked, returned, earned int
			f.row(t, `SELECT count(*) FILTER(WHERE event_type='visit.completed'),count(*) FILTER(WHERE event_type='reward.unlocked'),count(*) FILTER(WHERE event_type='customer.returned'),count(*) FILTER(WHERE event_type='bonus.earned') FROM customer_events WHERE customer_id=$1`, []any{f.customer}, &completed, &unlocked, &returned, &earned)
			if completed != 1 || unlocked != 1 || returned != 1 || earned != credits {
				t.Fatalf("duplicate/missing events: visits=%d unlocked=%d returned=%d earned=%d", completed, unlocked, returned, earned)
			}
			// A later real visit is accepted; the next threshold issues a second gift.
			for visit := 3; visit <= 4; visit++ {
				f.exec(t, `UPDATE visits SET created_at=now()-interval '10 minutes' WHERE customer_id=$1`, f.customer)
				loyaltyResponse(t, f.call(t.Context(), "visit", ""), http.StatusCreated, "")
				f.assertVisits(t, visit, points*(visit-1), credits*(visit-1), visit/2)
			}
		})
	}
}

func TestLoyaltyPostgresVisitDailyLimit(t *testing.T) {
	f := newLoyaltyFixture(t)
	f.prepareVisits(t, 20, 4)
	results := f.concurrent(t, `SELECT id FROM customers WHERE id=$1 FOR UPDATE`, f.customer, []string{"visit", "visit"}, []string{"", ""})
	created := 0
	for _, w := range results {
		if w.Code == http.StatusCreated {
			created++
		} else {
			loyaltyResponse(t, w, http.StatusConflict, "DUPLICATE_VISIT")
		}
	}
	if created != 1 {
		t.Fatalf("created=%d, want 1", created)
	}
	f.exec(t, `UPDATE visits SET created_at=now()-interval '10 minutes' WHERE customer_id=$1`, f.customer)
	loyaltyResponse(t, f.call(t.Context(), "visit", ""), http.StatusConflict, "VISIT_LIMIT_REACHED")
	f.assertVisits(t, 5, 20, 1, 0)
}

func TestLoyaltyPostgresVisitWithOnePoolConnection(t *testing.T) {
	f := newLoyaltyFixture(t)
	f.prepareVisits(t, 7, 1)
	cfg := f.db.Config()
	cfg.MaxConns = 1
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	f.api.db = db
	// Once the mutation owns the pool's last connection, it must not acquire
	// another to read the points rule. Under load the same stall affects larger pools.
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	data := loyaltyResponse(t, f.call(ctx, "visit", ""), http.StatusCreated, "")
	if data["pointsAdded"] != float64(7) {
		t.Fatalf("configured points were lost: %v", data)
	}
	f.assertVisits(t, 2, 7, 1, 1)
}

func TestLoyaltyPostgresVisitReplayAfterLostResponse(t *testing.T) {
	for _, points := range []int{20, 0} {
		t.Run(fmt.Sprintf("points_%d", points), func(t *testing.T) {
			f := newLoyaltyFixture(t)
			f.prepareVisits(t, points, 1)
			first := loyaltyResponse(t, f.call(t.Context(), "visit", "lost-response"), http.StatusCreated, "")
			f.exec(t, `UPDATE visits SET created_at=now()-interval '3 minutes' WHERE customer_id=$1`, f.customer)
			f.exec(t, `UPDATE loyalty_rules SET actions='{"amount":99}' WHERE company_id=$1`, f.company)
			replay := func() {
				t.Helper()
				data := loyaltyResponse(t, f.call(t.Context(), "visit", "lost-response"), http.StatusCreated, "")
				for _, field := range []string{"id", "pointsAdded", "balance", "totalVisits", "reward"} {
					if data[field] != first[field] {
						t.Fatalf("replay %s=%v, originally %v", field, data[field], first[field])
					}
				}
				if data["idempotentReplay"] != true {
					t.Fatalf("not a replay: %v", data)
				}
			}
			replay()
			credits := 0
			if points > 0 {
				credits = 1
			}
			f.assertVisits(t, 2, points, credits, 1)
			loyaltyResponse(t, f.call(t.Context(), "visit", "next-real-visit"), http.StatusCreated, "")
			replay()
			loyaltyResponse(t, f.visitCall(t.Context(), "lost-response", map[string]any{"comment": "changed operation"}), http.StatusConflict, "IDEMPOTENCY_CONFLICT")
			var otherCustomer, otherBranch string
			f.row(t, `INSERT INTO customers(company_id,first_name,phone) VALUES($1,'Other fixture','+77000000001') RETURNING id`, []any{f.company}, &otherCustomer)
			f.row(t, `INSERT INTO branches(company_id,name,address) VALUES($1,'Other branch','Test') RETURNING id`, []any{f.company}, &otherBranch)
			loyaltyResponse(t, f.visitCall(t.Context(), "lost-response", map[string]any{"customerId": otherCustomer}), http.StatusConflict, "IDEMPOTENCY_CONFLICT")
			loyaltyResponse(t, f.visitCall(t.Context(), "lost-response", map[string]any{"branchId": otherBranch}), http.StatusConflict, "IDEMPOTENCY_CONFLICT")
			f.assertVisits(t, 3, points+99, credits+1, 1)
		})
	}
}

func TestLoyaltyPostgresConcurrentVisitReplay(t *testing.T) {
	f := newLoyaltyFixture(t)
	f.prepareVisits(t, 20, 1)
	results := f.concurrent(t, `SELECT id FROM customers WHERE id=$1 FOR UPDATE`, f.customer, []string{"visit", "visit"}, []string{"same-visit", "same-visit"})
	replays := 0
	var id any
	for _, w := range results {
		data := loyaltyResponse(t, w, http.StatusCreated, "")
		if id != nil && data["id"] != id {
			t.Fatalf("concurrent retries created different visits: %v / %v", id, data["id"])
		}
		id = data["id"]
		if data["idempotentReplay"] == true {
			replays++
		}
	}
	if replays != 1 {
		t.Fatalf("replays=%d, want 1", replays)
	}
	f.assertVisits(t, 2, 20, 1, 1)
}

func TestLoyaltyPostgresMutationRollback(t *testing.T) {
	for _, operation := range []string{"visit", "post", "patch"} {
		t.Run(operation, func(t *testing.T) {
			f := newLoyaltyFixture(t)
			f.prepareVisits(t, 20, 1)
			// Fail after counters, ledger, inventory and reward audit have been written.
			f.exec(t, `ALTER TABLE customer_events ADD CONSTRAINT loyalty_test_event_failure CHECK(event_type NOT IN ('bonus.earned','reward.redeemed')) NOT VALID`)
			code := "REWARD_TRANSITION_FAILED"
			if operation == "visit" {
				code = "VISIT_FAILED"
			}
			loyaltyResponse(t, f.call(t.Context(), operation, "rollback-retry"), http.StatusInternalServerError, code)
			f.assertVisits(t, 1, 0, 0, 0)
			f.assertRedemption(t, false)
			var progress, events, jobs int
			f.row(t, `SELECT (SELECT count(*) FROM customer_reward_progress WHERE customer_id=$1),(SELECT count(*) FROM customer_events WHERE customer_id=$1),(SELECT count(*) FROM integration_jobs WHERE company_id=$2)`, []any{f.customer, f.company}, &progress, &events, &jobs)
			if progress != 0 || events != 0 || jobs != 0 {
				t.Fatalf("failed mutation left progress=%d events=%d jobs=%d", progress, events, jobs)
			}
			f.exec(t, `ALTER TABLE customer_events DROP CONSTRAINT loyalty_test_event_failure`)
			if operation == "visit" {
				loyaltyResponse(t, f.call(t.Context(), operation, "rollback-retry"), http.StatusCreated, "")
				f.assertVisits(t, 2, 20, 1, 1)
			} else {
				loyaltyResponse(t, f.call(t.Context(), operation, "rollback-retry"), http.StatusOK, "")
				f.assertRedemption(t, true)
			}
		})
	}
}

func (f *loyaltyFixture) seedBonus(t *testing.T) {
	t.Helper()
	f.exec(t, `UPDATE customers SET total_points=50 WHERE id=$1`, f.customer)
	f.exec(t, `WITH credit AS (
		INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description,created_at)
		VALUES($1,$2,'credit',50,50,'Fixture initial balance',now()-interval '1 day') RETURNING id
	) INSERT INTO bonus_lots(company_id,customer_id,source_ledger_id,issued_amount,remaining_amount,monetary_value,status)
	SELECT $1,$2,id,50,50,50,'active' FROM credit`, f.company, f.customer)
}

func (f *loyaltyFixture) assertBonus(t *testing.T, operation string, applied bool) {
	t.Helper()
	var balance, ledger, lotBalance, redemptions, events, jobs, audits int
	f.row(t, `SELECT total_points FROM customers WHERE id=$1`, []any{f.customer}, &balance)
	f.row(t, `SELECT count(*) FROM bonus_ledger WHERE customer_id=$1`, []any{f.customer}, &ledger)
	f.row(t, `SELECT coalesce(sum(remaining_amount),0) FROM bonus_lots WHERE customer_id=$1`, []any{f.customer}, &lotBalance)
	f.row(t, `SELECT count(*) FROM bonus_lot_redemptions WHERE customer_id=$1`, []any{f.customer}, &redemptions)
	f.row(t, `SELECT count(*) FROM customer_events WHERE customer_id=$1`, []any{f.customer}, &events)
	f.row(t, `SELECT count(*) FROM integration_jobs WHERE company_id=$1`, []any{f.company}, &jobs)
	f.row(t, `SELECT count(*) FROM audit_logs WHERE company_id=$1 AND action='loyalty.manual_bonus'`, []any{f.company}, &audits)
	wantBalance, wantWrites, wantRedemptions := 50, 0, 0
	if applied {
		wantBalance, wantWrites = 60, 1
		if operation == "debit" {
			wantBalance, wantRedemptions = 40, 1
		}
	}
	if balance != wantBalance || lotBalance != wantBalance || ledger != 1+wantWrites || redemptions != wantRedemptions || events != wantWrites || jobs != wantWrites || audits != wantWrites {
		t.Fatalf("bonus balance=%d lots=%d ledger=%d redemptions=%d events=%d jobs=%d audits=%d; want balance=%d writes=%d redemptions=%d", balance, lotBalance, ledger, redemptions, events, jobs, audits, wantBalance, wantWrites, wantRedemptions)
	}
}

func TestLoyaltyPostgresConcurrentBonus(t *testing.T) {
	for _, operation := range []string{"credit", "debit"} {
		for _, keyMode := range []string{"same", "different", "missing"} {
			t.Run(operation+"/"+keyMode, func(t *testing.T) {
				f := newLoyaltyFixture(t)
				f.seedBonus(t)
				keys := []string{"bonus-retry", "bonus-retry"}
				if keyMode == "different" {
					keys[1] = "new-operation"
				} else if keyMode == "missing" {
					keys = []string{"", ""}
				}
				results := f.concurrent(t, `SELECT id FROM customers WHERE id=$1 FOR UPDATE`, f.customer, []string{operation, operation}, keys)
				succeeded, replays := 0, 0
				for _, w := range results {
					if w.Code == http.StatusCreated || keyMode == "same" {
						data := loyaltyResponse(t, w, http.StatusCreated, "")
						succeeded++
						if data["idempotentReplay"] == true {
							replays++
						}
					} else {
						loyaltyResponse(t, w, http.StatusConflict, "DUPLICATE_BONUS_OPERATION")
					}
				}
				if (keyMode == "same" && (succeeded != 2 || replays != 1)) || (keyMode != "same" && (succeeded != 1 || replays != 0)) {
					t.Fatalf("successes=%d replays=%d", succeeded, replays)
				}
				f.assertBonus(t, operation, true)
				if keyMode == "same" {
					// A response lost for longer than the cooldown still replays safely.
					f.exec(t, `UPDATE bonus_ledger SET created_at=now()-interval '1 minute' WHERE customer_id=$1`, f.customer)
					data := loyaltyResponse(t, f.call(t.Context(), operation, keys[0]), http.StatusCreated, "")
					if data["idempotentReplay"] != true {
						t.Fatalf("delayed retry did not replay: %v", data)
					}
					loyaltyResponse(t, f.bonusCall(t.Context(), operation, 11, keys[0]), http.StatusConflict, "IDEMPOTENCY_CONFLICT")
					f.assertBonus(t, operation, true)
				}
			})
		}
	}
}

func TestLoyaltyPostgresBonusRollback(t *testing.T) {
	for _, operation := range []string{"credit", "debit"} {
		t.Run(operation, func(t *testing.T) {
			f := newLoyaltyFixture(t)
			f.seedBonus(t)
			f.exec(t, `ALTER TABLE customer_events ADD CONSTRAINT loyalty_test_bonus_failure CHECK(event_type NOT IN ('bonus.earned','bonus.spent')) NOT VALID`)
			loyaltyResponse(t, f.call(t.Context(), operation, "rollback-retry"), http.StatusInternalServerError, "BONUS_FAILED")
			f.assertBonus(t, operation, false)
			f.exec(t, `ALTER TABLE customer_events DROP CONSTRAINT loyalty_test_bonus_failure`)
			loyaltyResponse(t, f.call(t.Context(), operation, "rollback-retry"), http.StatusCreated, "")
			f.assertBonus(t, operation, true)
		})
	}
}
