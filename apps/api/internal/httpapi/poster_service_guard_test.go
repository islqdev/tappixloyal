package httpapi

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	posintegration "github.com/tappix/platform/apps/api/internal/integration"
)

func TestPosterServiceGuardRunsInsideBothCanonicalTransactions(t *testing.T) {
	p := newPosterJobFixture(t)
	p.f.exec(t, `CREATE TABLE guard_probe(value int)`)
	denied := errors.New("synthetic guard denied")
	calls := 0
	service := posintegration.NewServiceWithGuard(p.db, func(ctx context.Context, tx pgx.Tx) error {
		calls++
		if _, err := tx.Exec(ctx, `INSERT INTO guard_probe VALUES(1)`); err != nil {
			return err
		}
		return denied
	})
	input := posintegration.CanonicalTransaction{CompanyID: p.company, ConnectionID: p.connection, Provider: "poster", ExternalID: "guard-denied", Status: "completed", OccurredAt: time.Now(), GrossAmount: 100, NetAmount: 100}
	if _, err := service.Ingest(t.Context(), input); !errors.Is(err, denied) {
		t.Fatalf("ingest guard=%v", err)
	}
	if _, err := service.Refund(t.Context(), posintegration.RefundInput{CompanyID: p.company, OriginalID: "unused", ExternalID: "guard-refund", Amount: 1, Reason: "synthetic"}); !errors.Is(err, denied) {
		t.Fatalf("refund guard=%v", err)
	}
	var n int
	if err := p.db.QueryRow(t.Context(), `SELECT count(*) FROM guard_probe`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if calls != 2 || n != 0 {
		t.Fatalf("guard invocations=%d committed probe writes=%d", calls, n)
	}
}

func TestPosterServiceDefaultConstructorPreservesLedgerAndSubscription(t *testing.T) {
	p := newPosterJobFixture(t)
	input := posintegration.CanonicalTransaction{CompanyID: p.company, ConnectionID: p.connection, BranchID: p.f.branches[0], CustomerID: p.f.customers[0], Provider: "fixture", ExternalID: "default-service", Status: "completed", OccurredAt: time.Now(), GrossAmount: 100, NetAmount: 100, CashPaidAmount: 100, BonusEarned: 5, Currency: "KZT"}
	service := posintegration.NewService(p.db)
	result, err := service.Ingest(t.Context(), input)
	if err != nil {
		t.Fatal(err)
	}
	duplicate, err := posintegration.NewServiceWithGuard(p.db, nil).Ingest(t.Context(), input)
	if err != nil || !duplicate.Duplicate || duplicate.TransactionID != result.TransactionID {
		t.Fatalf("default service duplicate=%+v err=%v", duplicate, err)
	}
	var count int
	if err = p.db.QueryRow(t.Context(), `SELECT count(*) FROM bonus_ledger WHERE company_id=$1 AND sales_transaction_id=$2`, p.company, result.TransactionID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("unchanged ledger count=%d err=%v", count, err)
	}
	if _, err = service.Refund(t.Context(), posintegration.RefundInput{CompanyID: p.company, OriginalID: result.TransactionID, ExternalID: "default-refund", Amount: 10, Reason: "Synthetic"}); err != nil {
		t.Fatalf("unchanged default refund: %v", err)
	}
	p.f.exec(t, `UPDATE subscriptions SET status='cancelled' WHERE company_id=$1`, p.company)
	input.ExternalID = "inactive-subscription"
	if _, err = service.Ingest(t.Context(), input); !errors.Is(err, posintegration.ErrSubscriptionInactive) {
		t.Fatalf("default subscription check=%v", err)
	}
	if _, err = service.Refund(t.Context(), posintegration.RefundInput{CompanyID: p.company, OriginalID: result.TransactionID, ExternalID: "inactive-refund", Amount: 1, Reason: "Synthetic"}); !errors.Is(err, posintegration.ErrSubscriptionInactive) {
		t.Fatalf("default refund subscription check=%v", err)
	}
}

func TestPosterServiceGuardLocksOwnershipThroughCommit(t *testing.T) {
	p := newPosterJobFixture(t)
	claim, err := claimPosterJob(t.Context(), p.db, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer claim.close()
	// Stop a canonical transaction after its ownership guard, before the rest
	// of ingestion. Attempting to replace the token must wait for its rollback.
	guarded := make(chan struct{})
	release := make(chan struct{})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	service := posintegration.NewServiceWithGuard(p.db, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT guard_poster_job($1,$2,$3,$4)`, claim.id, claim.token, claim.company, claim.connection); err != nil {
			return err
		}
		close(guarded)
		select {
		case <-release:
			return errors.New("synthetic operation stopped")
		case <-ctx.Done():
			return ctx.Err()
		}
	})
	done := make(chan error, 1)
	go func() {
		_, err := service.Ingest(ctx, posintegration.CanonicalTransaction{CompanyID: p.company, ConnectionID: p.connection, Provider: "poster", ExternalID: "locked", Status: "completed", OccurredAt: time.Now()})
		done <- err
	}()
	select {
	case <-guarded:
	case <-time.After(time.Second):
		t.Fatal("canonical guard not reached")
	}
	limited, stop := context.WithTimeout(t.Context(), 100*time.Millisecond)
	_, err = p.db.Exec(limited, `UPDATE integration_jobs SET lease_token=gen_random_uuid() WHERE id=$1`, claim.id)
	stop()
	var token string
	p.f.row(t, `SELECT lease_token FROM integration_jobs WHERE id=$1`, &token, claim.id)
	close(release)
	<-done
	if err == nil {
		t.Fatal("reclaimer replaced token inside a guarded canonical transaction")
	}
	if token != claim.token {
		t.Fatal("canonical transaction did not retain ownership row lock")
	}
}
