package httpapi

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

var errCustomerQuotaReached = errors.New("customer quota reached")

// Every customer creator holds company SHARE before the company-scoped advisory
// lock. Reversing that order can deadlock with a queued company restriction and
// a Poster writer that already holds SHARE. Never upgrade SHARE to UPDATE here.
// The caller must keep this transaction open through the customer INSERT.
// matchPhone is only for Poster: matching a live customer consumes no capacity.
func checkCustomerCreationQuota(ctx context.Context, tx pgx.Tx, company, matchPhone string) (entitlementSnapshot, error) {
	var id string
	if err := tx.QueryRow(ctx, `SELECT id FROM companies WHERE id=$1 FOR SHARE`, company).Scan(&id); err != nil {
		return entitlementSnapshot{}, err
	}
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('customer-quota:'||$1::text,0))`, company); err != nil {
		return entitlementSnapshot{}, err
	}
	if matchPhone != "" {
		err := tx.QueryRow(ctx, `SELECT id FROM customers WHERE company_id=$1 AND phone=$2 AND deleted_at IS NULL FOR UPDATE`, company, matchPhone).Scan(&id)
		if err == nil {
			return entitlementSnapshot{}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return entitlementSnapshot{}, err
		}
	}
	quota, err := readEntitlement(ctx, tx, company, "customers")
	if err != nil {
		return quota, err
	}
	if !quota.Enabled || !quota.Writable || (quota.Limit != nil && quota.Used >= *quota.Limit) {
		return quota, errCustomerQuotaReached
	}
	return quota, nil
}
