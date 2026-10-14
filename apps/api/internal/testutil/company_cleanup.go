// Package testutil contains helpers used only by database tests.
package testutil

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// CompanyCleanup must be registered immediately after creating the fixture.
// Register db.Close with t.Cleanup before this helper so the pool stays open.
// Tables are explicit, child-first, and all deletes are scoped to this company.
func CompanyCleanup(t *testing.T, db *pgxpool.Pool, company string, tables ...string) {
	t.Helper()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			for _, table := range tables {
				if _, err := tx.Exec(ctx, "DELETE FROM "+pgx.Identifier{"public", table}.Sanitize()+" WHERE company_id=$1", company); err != nil {
					return err
				}
			}
			_, err := tx.Exec(ctx, `DELETE FROM companies WHERE id=$1`, company)
			return err
		})
		if err != nil {
			t.Errorf("company fixture cleanup failed: %v", err)
		}
	})
}
