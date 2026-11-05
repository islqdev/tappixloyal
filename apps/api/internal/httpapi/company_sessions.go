package httpapi

import "context"

// Capture once at login, never on refresh. Wallet cards added later require a
// new verified login; unblocking a company cannot revive old wallet access.
func (a *api) captureCompanyEpochs(ctx context.Context, session sessionData) (map[string]int64, error) {
	if session.Role == "super_admin" {
		return nil, nil
	}
	epochs := make(map[string]int64)
	var epoch int64
	if err := a.db.QueryRow(ctx, `SELECT auth_epoch FROM companies WHERE id=$1 AND status='active' AND deleted_at IS NULL`, session.CompanyID).Scan(&epoch); err != nil {
		return nil, err
	}
	epochs[session.CompanyID] = epoch
	if session.Role != "customer" || session.WalletProof == nil {
		return epochs, nil
	}
	query := `SELECT DISTINCT co.id,co.auth_epoch FROM companies co JOIN customers cu ON cu.company_id=co.id WHERE co.status='active' AND co.deleted_at IS NULL AND cu.deleted_at IS NULL AND `
	switch session.WalletProof.Provider {
	case "email":
		query += `EXISTS(SELECT 1 FROM customer_verified_emails e WHERE e.company_id=co.id AND e.customer_id=cu.id AND e.email=$1)`
	case "telegram":
		query += `EXISTS(SELECT 1 FROM telegram_customer_links t WHERE t.company_id=co.id AND t.customer_id=cu.id AND t.telegram_user_id::text=$1)`
	default:
		return nil, errInvalidSession
	}
	rows, err := a.db.Query(ctx, query, session.WalletProof.Value)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id, &epoch); err != nil {
			return nil, err
		}
		// Keep the anchor's initial epoch so a concurrent block cannot renew it.
		if id != session.CompanyID {
			epochs[id] = epoch
		}
	}
	return epochs, rows.Err()
}
