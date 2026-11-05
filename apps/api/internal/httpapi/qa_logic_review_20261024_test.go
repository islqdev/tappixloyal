package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Only synthetic data in newTenantGuestFixture's disposable database.
func TestQALogicExpiredSubscriptionReadsMatchWriteGate(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `UPDATE subscriptions SET status='trial',current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, f.companies[0])
	f.exec(t, `UPDATE subscriptions SET status='active',current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, f.companies[1])
	f.exec(t, `UPDATE subscriptions SET status='past_due',current_period_ends_at=now()-interval '1 day' WHERE company_id=$1`, f.companies[2])
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		StartSubscriptionLifecycleWorker(ctx, f.a.db)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("subscription worker did not stop")
		}
	})
	deadline := time.Now().Add(5 * time.Second)
	for {
		var count int
		if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM subscriptions WHERE status='expired'`).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("lifecycle worker did not expire both trial and active subscriptions")
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	for i, name := range []string{"trial", "paid"} {
		t.Run(name, func(t *testing.T) {
			token := f.token(t, f.owners[i], f.companies[i], "company_owner", nil)
			loyaltyResponse(t, f.call("POST", "/api/v1/customers", token, "", `{}`), http.StatusPaymentRequired, "SUBSCRIPTION_EXPIRED")
			qaLogicSubscriptionStatus(t, f, i, "expired")
		})
	}
	var graceStatus string
	f.row(t, `SELECT status FROM subscriptions WHERE company_id=$1`, &graceStatus, f.companies[2])
	if graceStatus != "past_due" {
		t.Errorf("worker unexpectedly changed configured grace status to %s", graceStatus)
	}
}

func qaLogicSubscriptionStatus(t *testing.T, f *tenantGuestFixture, i int, want string) {
	t.Helper()
	token := f.token(t, f.owners[i], f.companies[i], "company_owner", nil)
	data := loyaltyResponse(t, f.call("GET", "/api/v1/subscription", token, "", ""), http.StatusOK, "")
	if data["status"] != want {
		t.Errorf("owner status=%v, want %s", data["status"], want)
	}
	r := httptest.NewRequest("GET", "/", nil)
	r.SetPathValue("id", f.companies[i])
	w := httptest.NewRecorder()
	f.a.adminCompanyDetail(w, r)
	data = loyaltyResponse(t, w, http.StatusOK, "")
	if data["subscription"].(map[string]any)["status"] != want {
		t.Errorf("admin subscription=%v, want %s", data["subscription"], want)
	}
}

func TestQALogicMissingSubscriptionIsNotAdvertisedAsTrial(t *testing.T) {
	f := newTenantGuestFixture(t)
	f.exec(t, `DELETE FROM subscriptions WHERE company_id=$1`, f.companies[0])
	qaLogicSubscriptionStatus(t, f, 0, "expired")
}

func TestQALogicSubscriptionReadStatesBeforeAndAfterSweep(t *testing.T) {
	f := newTenantGuestFixture(t)
	for _, tc := range []struct{ status, interval, want string }{
		{"trial", "1 day", "trial"}, {"active", "1 day", "active"},
		{"trial", "-1 second", "expired"}, {"active", "-1 second", "expired"},
		{"expired", "1 day", "expired"}, {"cancelled", "1 day", "cancelled"},
		{"past_due", "-1 day", "past_due"},
	} {
		t.Run(tc.status+tc.interval, func(t *testing.T) {
			f.exec(t, `UPDATE subscriptions SET status=$2,current_period_ends_at=now()+$3::interval WHERE company_id=$1`, f.companies[0], tc.status, tc.interval)
			qaLogicSubscriptionStatus(t, f, 0, tc.want)
		})
	}
}

type qaLogicPartnerFixture struct {
	*tenantGuestFixture
	tokens                         [3]string
	partnership, offer, code, sale string
}

func newQALogicPartnerFixture(t *testing.T) *qaLogicPartnerFixture {
	t.Helper()
	t.Setenv("PAID_EGRESS_ENABLED", "false")
	f := &qaLogicPartnerFixture{tenantGuestFixture: newTenantGuestFixture(t), code: "QA-LOGIC-OFFER"}
	for i := range f.tokens {
		f.tokens[i] = f.token(t, f.owners[i], f.companies[i], "company_owner", nil)
	}
	data := loyaltyResponse(t, f.call("POST", "/api/v1/partnerships", f.tokens[0], "", fmt.Sprintf(`{"partnerCompanyId":%q,"name":"QA partner"}`, f.companies[1])), http.StatusCreated, "")
	f.partnership = data["id"].(string)
	approve := "/api/v1/partnerships/" + f.partnership + "/approve"
	loyaltyResponse(t, f.call("POST", approve, f.tokens[0], "", `{}`), http.StatusNotFound, "PARTNERSHIP_NOT_PENDING")
	loyaltyResponse(t, f.call("POST", approve, f.tokens[2], "", `{}`), http.StatusNotFound, "PARTNERSHIP_NOT_PENDING")
	loyaltyResponse(t, f.call("POST", approve, f.tokens[1], "", `{}`), http.StatusOK, "")
	body := fmt.Sprintf(`{"sourceCompanyId":%q,"rewardCompanyId":%q,"code":%q,"name":"QA bonus","rewardPoints":40,"minimumSourcePurchase":100,"maxRedemptions":3,"maxPerCustomer":1}`, f.companies[0], f.companies[1], f.code)
	data = loyaltyResponse(t, f.call("POST", "/api/v1/partnerships/"+f.partnership+"/offers", f.tokens[1], "", body), http.StatusCreated, "")
	f.offer = data["id"].(string)
	f.row(t, `INSERT INTO sales_transactions(company_id,customer_id,branch_id,provider,external_id,occurred_at,gross_amount,net_amount) VALUES($1,$2,$3,'qa-fixture','qa-sale',now(),500,500) RETURNING id`, &f.sale, f.companies[0], f.customers[0], f.branches[0])
	return f
}

func (f *qaLogicPartnerFixture) request(key string) partnershipRedeemInput {
	return partnershipRedeemInput{Code: f.code, TargetCustomerID: f.customers[1], SourceTransactionID: f.sale, IdempotencyKey: key}
}

func (f *qaLogicPartnerFixture) redeem(caller int, in partnershipRedeemInput) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(in)
	return f.call("POST", "/api/v1/partnership-offers/redeem", f.tokens[caller], "", string(raw))
}

func (f *qaLogicPartnerFixture) directRedeem(ctx context.Context, in partnershipRedeemInput) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(in)
	r := httptest.NewRequest("POST", "/api/v1/partnership-offers/redeem", strings.NewReader(string(raw)))
	r = r.WithContext(context.WithValue(ctx, identityKey, tokenClaims{Subject: f.owners[0], CompanyID: f.companies[0], Role: "company_owner"}))
	w := httptest.NewRecorder()
	f.a.redeemPartnershipOffer(w, r)
	return w
}

func (f *qaLogicPartnerFixture) assertUnchangedCards(t *testing.T) {
	t.Helper()
	for i, customer := range f.customers {
		var points, visits, ledger, visitRows, awards, lots int
		err := f.a.db.QueryRow(t.Context(), `SELECT total_points,total_visits,(SELECT count(*) FROM bonus_ledger WHERE customer_id=$1),(SELECT count(*) FROM visits WHERE customer_id=$1),(SELECT count(*) FROM partnership_redemptions WHERE target_customer_id=$1),(SELECT count(*) FROM bonus_lots WHERE customer_id=$1) FROM customers WHERE id=$1`, customer).Scan(&points, &visits, &ledger, &visitRows, &awards, &lots)
		if err != nil || points != (i+1)*111 || visits != i+1 || ledger != 1 || visitRows != 1 || awards != 0 || lots != 0 {
			t.Fatalf("card %d changed: points=%d visits=%d ledger=%d visitRows=%d awards=%d lots=%d err=%v", i, points, visits, ledger, visitRows, awards, lots, err)
		}
	}
}

func TestQALogicPartnerOfferOnlyRewardCompanyCanCreate(t *testing.T) {
	for _, reward := range []int{0, 1} {
		t.Run(fmt.Sprintf("reward_%d", reward), func(t *testing.T) {
			f := newQALogicPartnerFixture(t)
			source := 1 - reward
			body := fmt.Sprintf(`{"sourceCompanyId":%q,"rewardCompanyId":%q,"code":"QA-AUTHORITY","name":"Own funded offer","rewardPoints":40}`, f.companies[source], f.companies[reward])
			path := "/api/v1/partnerships/" + f.partnership + "/offers"
			loyaltyResponse(t, f.call("POST", path, f.tokens[source], "", body), http.StatusForbidden, "REWARD_COMPANY_FORBIDDEN")
			loyaltyResponse(t, f.call("POST", path, f.tokens[2], "", body), http.StatusForbidden, "REWARD_COMPANY_FORBIDDEN")
			var count int
			if err := f.a.db.QueryRow(t.Context(), `SELECT count(*) FROM partnership_offers`).Scan(&count); err != nil || count != 1 {
				t.Fatalf("unauthorized creation wrote an offer: count=%d error=%v", count, err)
			}
			loyaltyResponse(t, f.call("POST", path, f.tokens[reward], "", body), http.StatusCreated, "")
			f.assertUnchangedCards(t)
		})
	}
}

func TestQALogicPartnerLegacyRedemptionExplicitlyDisabled(t *testing.T) {
	for _, reward := range []int{0, 1} {
		t.Run(fmt.Sprintf("reward_%d", reward), func(t *testing.T) {
			f := newQALogicPartnerFixture(t)
			source := 1 - reward
			// An offer created by the other company before the restriction.
			f.exec(t, `UPDATE partnership_offers SET source_company_id=$2,reward_company_id=$3,created_by=$4 WHERE id=$1`, f.offer, f.companies[source], f.companies[reward], f.owners[source])
			in := f.request("legacy-offer")
			in.TargetCustomerID = f.customers[reward]
			loyaltyResponse(t, f.redeem(source, in), http.StatusForbidden, "PARTNER_CROSS_COMPANY_CREDIT_DISABLED")
			// No new authority to read the source company's receipts is granted.
			for _, caller := range []int{reward, 2} {
				loyaltyResponse(t, f.redeem(caller, in), http.StatusNotFound, "OFFER_NOT_FOUND")
			}
			f.assertUnchangedCards(t)
		})
	}
}

func TestQALogicPartnerRetriesAndChangedPayloadCannotCredit(t *testing.T) {
	f := newQALogicPartnerFixture(t)
	in := f.request("same-request")
	for _, field := range []string{"original", "exact-same-payload", "customer", "transaction", "key"} {
		t.Run(field, func(t *testing.T) {
			changed := in
			switch field {
			case "customer":
				changed.TargetCustomerID = f.customers[2]
			case "transaction":
				changed.SourceTransactionID = f.companies[2]
			case "key":
				changed.IdempotencyKey = "new-request"
			}
			loyaltyResponse(t, f.redeem(0, changed), http.StatusForbidden, "PARTNER_CROSS_COMPANY_CREDIT_DISABLED")
			f.assertUnchangedCards(t)
		})
	}
	changed := in
	changed.Code = "MISSING-OFFER"
	loyaltyResponse(t, f.redeem(0, changed), http.StatusNotFound, "OFFER_NOT_FOUND")
	f.exec(t, `UPDATE partnership_offers SET starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' WHERE id=$1`, f.offer)
	loyaltyResponse(t, f.redeem(0, in), http.StatusNotFound, "OFFER_NOT_FOUND")
	f.assertUnchangedCards(t)
}

func TestQALogicPartnerHistoricalSuccessCannotBeReplayed(t *testing.T) {
	f := newQALogicPartnerFixture(t)
	// Historical data is preserved, not reversed or credited a second time.
	var ledger string
	f.row(t, `INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description) VALUES($1,$2,'credit',40,262,'Legacy partner bonus') RETURNING id`, &ledger, f.companies[1], f.customers[1])
	f.exec(t, `UPDATE customers SET total_points=262 WHERE id=$1`, f.customers[1])
	f.exec(t, `INSERT INTO partnership_redemptions(partnership_id,offer_id,source_company_id,reward_company_id,target_customer_id,source_transaction_id,bonus_ledger_id,reward_points,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,40,'historic-key')`, f.partnership, f.offer, f.companies[0], f.companies[1], f.customers[1], f.sale, ledger)
	for i := 0; i < 2; i++ {
		loyaltyResponse(t, f.redeem(0, f.request("historic-key")), http.StatusForbidden, "PARTNER_CROSS_COMPANY_CREDIT_DISABLED")
	}
	var balance, entries, redemptions int
	err := f.a.db.QueryRow(t.Context(), `SELECT total_points,(SELECT count(*) FROM bonus_ledger WHERE customer_id=$1),(SELECT count(*) FROM partnership_redemptions WHERE offer_id=$2) FROM customers WHERE id=$1`, f.customers[1], f.offer).Scan(&balance, &entries, &redemptions)
	if err != nil || balance != 262 || entries != 2 || redemptions != 1 {
		t.Fatalf("historical data mutated: balance=%d entries=%d redemptions=%d err=%v", balance, entries, redemptions, err)
	}
}

func TestQALogicPartnerUnavailableCompanyCheckedInTransaction(t *testing.T) {
	for _, side := range []int{0, 1} {
		for _, mutation := range []string{"status='blocked'", "deleted_at=now()"} {
			t.Run(fmt.Sprintf("side_%d/%s", side, mutation), func(t *testing.T) {
				f := newQALogicPartnerFixture(t)
				f.exec(t, `UPDATE companies SET `+mutation+` WHERE id=$1`, f.companies[side])
				// Simulate already-passed authentication before company blocking.
				loyaltyResponse(t, f.directRedeem(t.Context(), f.request("stale-auth")), http.StatusConflict, "PARTNER_COMPANY_UNAVAILABLE")
				f.assertUnchangedCards(t)
			})
		}
	}
}

// Hold a real row lock until every handler is waiting in PostgreSQL.
func (f *qaLogicPartnerFixture) race(t *testing.T, lockSQL, id string, inputs []partnershipRedeemInput) []*httptest.ResponseRecorder {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cfg := f.a.db.Config()
	app := "qa_partner_" + strings.ReplaceAll(f.offer, "-", "")
	cfg.ConnConfig.RuntimeParams["application_name"] = app
	cfg.MaxConns = 8
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	original := f.a.db
	f.a.db = db
	defer func() { f.a.db = original }()
	tx, err := db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(ctx, lockSQL, id); err != nil {
		t.Fatal(err)
	}
	results := make([]*httptest.ResponseRecorder, len(inputs))
	var workers sync.WaitGroup
	for i := range inputs {
		workers.Add(1)
		go func() {
			defer workers.Done()
			results[i] = f.directRedeem(ctx, inputs[i])
		}()
	}
	waiting := 0
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		err = db.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'`, app).Scan(&waiting)
		if err != nil || waiting == len(inputs) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	commitErr := tx.Commit(ctx)
	workers.Wait()
	if err != nil || commitErr != nil || waiting != len(inputs) {
		t.Fatalf("wanted %d blocked calls; got %d (query=%v commit=%v)", len(inputs), waiting, err, commitErr)
	}
	return results
}

func TestQALogicPartnerConcurrentCompanyBlock(t *testing.T) {
	for _, side := range []int{0, 1} {
		for _, mutation := range []string{"status='blocked'", "deleted_at=now()"} {
			t.Run(fmt.Sprintf("side_%d/%s", side, mutation), func(t *testing.T) {
				f := newQALogicPartnerFixture(t)
				results := f.race(t, `UPDATE companies SET `+mutation+` WHERE id=$1`, f.companies[side], []partnershipRedeemInput{f.request("blocking-race")})
				loyaltyResponse(t, results[0], http.StatusConflict, "PARTNER_COMPANY_UNAVAILABLE")
				f.assertUnchangedCards(t)
			})
		}
	}
}

func TestQALogicPartnerConcurrentRequestsCannotCredit(t *testing.T) {
	for _, mismatch := range []bool{false, true} {
		t.Run(fmt.Sprintf("mismatch_%v", mismatch), func(t *testing.T) {
			f := newQALogicPartnerFixture(t)
			inputs := []partnershipRedeemInput{f.request("racing-key"), f.request("racing-key")}
			if mismatch {
				inputs[1].TargetCustomerID = f.customers[2]
			}
			results := f.race(t, `SELECT id FROM companies WHERE id=$1 FOR UPDATE`, f.companies[1], inputs)
			for _, w := range results {
				loyaltyResponse(t, w, http.StatusForbidden, "PARTNER_CROSS_COMPANY_CREDIT_DISABLED")
			}
			f.assertUnchangedCards(t)
		})
	}
}

func TestQALogicPartnerQRDoesNotGrantCrossCompanyWrite(t *testing.T) {
	f := newQALogicPartnerFixture(t)
	for _, caller := range []int{0, 1} {
		for _, role := range []string{"company_owner", "employee"} {
			t.Run(fmt.Sprintf("caller_%d/%s", caller, role), func(t *testing.T) {
				other := 1 - caller
				user := f.owners[caller]
				if role == "employee" {
					user = f.staff[caller]
					f.exec(t, `UPDATE users SET branch_id=$2 WHERE id=$1`, user, f.branches[caller])
				}
				token := f.token(t, user, f.companies[caller], role, nil)
				// The scanner's QR payload resolves to customerId at this API boundary.
				loyaltyResponse(t, f.call("POST", "/api/v1/staff/customers/lookup", token, "", fmt.Sprintf(`{"customerId":%q}`, f.customers[other])), http.StatusNotFound, "CUSTOMER_NOT_FOUND")
				loyaltyResponse(t, f.call("POST", "/api/v1/staff/customers/lookup", token, "", fmt.Sprintf(`{"customerId":%q}`, f.customers[caller])), http.StatusOK, "")
				loyaltyResponse(t, f.call("POST", "/api/v1/visits", token, "", fmt.Sprintf(`{"customerId":%q,"branchId":%q,"idempotencyKey":"foreign-qr-visit"}`, f.customers[other], f.branches[caller])), http.StatusNotFound, "CUSTOMER_NOT_FOUND")
				loyaltyResponse(t, f.call("POST", "/api/v1/customers/"+f.customers[other]+"/bonus", token, "", fmt.Sprintf(`{"operation":"credit","amount":1,"description":"QA foreign QR boundary","branchId":%q,"idempotencyKey":"foreign-qr-bonus"}`, f.branches[caller])), http.StatusNotFound, "CUSTOMER_NOT_FOUND")
			})
		}
	}
	f.assertUnchangedCards(t)
}
