package httpapi

import (
	"sync"
	"testing"
)

func TestBonusExpiryIsAtomicPerLotUnderConcurrentWorkers(t *testing.T) {
	f := newTenantGuestFixture(t)
	company, customer := f.companies[0], f.customers[0]
	f.exec(t, `DELETE FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2`, company, customer)
	f.exec(t, `UPDATE customers SET total_points=170 WHERE company_id=$1 AND id=$2`, company, customer)
	f.exec(t, `INSERT INTO bonus_lots(company_id,customer_id,issued_amount,remaining_amount,issued_at,activates_at,expires_at)
		VALUES($1,$2,30,30,now()-interval '3 days',now()-interval '3 days',now()-interval '1 day'),
		      ($1,$2,40,40,now()-interval '3 days',now()-interval '3 days',now()-interval '1 day')`, company, customer)
	// Hold the first balance update long enough for the second worker to take
	// its statement snapshot. This makes the historical double-debit race
	// deterministic instead of relying on scheduler timing.
	f.exec(t, `CREATE FUNCTION slow_bonus_expiry_balance() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN PERFORM pg_sleep(0.15); RETURN NEW; END $$`)
	f.exec(t, `CREATE TRIGGER slow_bonus_expiry_balance BEFORE UPDATE OF total_points ON customers
		FOR EACH ROW WHEN (OLD.total_points IS DISTINCT FROM NEW.total_points)
		EXECUTE FUNCTION slow_bonus_expiry_balance()`)

	start := make(chan struct{})
	errs := make(chan error, 2)
	var workers sync.WaitGroup
	for range 2 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			<-start
			_, err := expireBonusLots(t.Context(), f.a.db, company)
			errs <- err
		}()
	}
	close(start)
	workers.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}

	var balance, ledgerAmount, liveLots int
	if err := f.a.db.QueryRow(t.Context(), `SELECT total_points,
		coalesce((SELECT sum(amount) FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2 AND operation='expire'),0),
		(SELECT count(*) FROM bonus_lots WHERE company_id=$1 AND customer_id=$2 AND remaining_amount>0)
		FROM customers WHERE company_id=$1 AND id=$2`, company, customer).Scan(&balance, &ledgerAmount, &liveLots); err != nil {
		t.Fatal(err)
	}
	if balance != 100 || ledgerAmount != 70 || liveLots != 0 {
		t.Fatalf("expiry invariant broken: balance=%d ledger=%d live_lots=%d; want 100, 70, 0", balance, ledgerAmount, liveLots)
	}
}

func TestBonusExpiryLedgerUsesOnlyAvailableBalance(t *testing.T) {
	f := newTenantGuestFixture(t)
	company, customer := f.companies[0], f.customers[0]
	f.exec(t, `DELETE FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2`, company, customer)
	f.exec(t, `DELETE FROM bonus_lots WHERE company_id=$1 AND customer_id=$2`, company, customer)
	f.exec(t, `UPDATE customers SET total_points=5 WHERE company_id=$1 AND id=$2`, company, customer)
	f.exec(t, `INSERT INTO bonus_lots(company_id,customer_id,issued_amount,remaining_amount,issued_at,activates_at,expires_at)
		VALUES($1,$2,10,10,now()-interval '3 days',now()-interval '3 days',now()-interval '1 day')`, company, customer)

	if _, err := expireBonusLots(t.Context(), f.a.db, company); err != nil {
		t.Fatal(err)
	}

	var balance, ledgerAmount, remaining int
	if err := f.a.db.QueryRow(t.Context(), `SELECT total_points,
		coalesce((SELECT sum(amount) FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2 AND operation='expire'),0),
		coalesce((SELECT sum(remaining_amount) FROM bonus_lots WHERE company_id=$1 AND customer_id=$2),0)
		FROM customers WHERE company_id=$1 AND id=$2`, company, customer).Scan(&balance, &ledgerAmount, &remaining); err != nil {
		t.Fatal(err)
	}
	if balance != 0 || ledgerAmount != 5 || remaining != 0 {
		t.Fatalf("expiry overstated the debit: balance=%d ledger=%d remaining=%d; want 0, 5, 0", balance, ledgerAmount, remaining)
	}
}
