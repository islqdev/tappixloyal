package httpapi

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func (a *api) bonusLiability(w http.ResponseWriter, r *http.Request) {
	var issued, active, redeemed, expired, liability, expected float64
	err := a.db.QueryRow(r.Context(), `WITH lots AS (
		SELECT coalesce(sum(issued_amount),0)::numeric issued,
		coalesce(sum(remaining_amount) FILTER(WHERE status='active' AND activates_at<=now() AND (expires_at IS NULL OR expires_at>now())),0)::numeric active,
		coalesce(sum((remaining_amount::numeric/issued_amount)*monetary_value) FILTER(WHERE status IN('pending','active') AND (expires_at IS NULL OR expires_at>now())),0) liability
		FROM bonus_lots WHERE company_id=$1
	), redemptions AS (SELECT coalesce(sum(redeemed_amount-restored_amount),0)::numeric redeemed FROM bonus_lot_redemptions WHERE company_id=$1),
	expirations AS (SELECT coalesce(sum(amount),0)::numeric expired FROM bonus_ledger WHERE company_id=$1 AND operation='expire')
	SELECT l.issued,l.active,r.redeemed,e.expired,l.liability,
		CASE WHEN l.issued=0 THEN 0 ELSE l.liability*least(1,r.redeemed/l.issued) END
	FROM lots l CROSS JOIN redemptions r CROSS JOIN expirations e`, companyID(r)).Scan(&issued, &active, &redeemed, &expired, &liability, &expected)
	if err != nil {
		fail(w, 500, "BONUS_LIABILITY_FAILED", "Не удалось рассчитать бонусные обязательства")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"currency": "KZT", "issued": issued, "active": active, "redeemed": redeemed, "expired": expired, "liability": liability, "expectedRedemptionCost": expected}})
}

func expireBonusLots(ctx context.Context, db *pgxpool.Pool, tenant string) (int64, error) {
	var expired int64
	for {
		tx, err := db.BeginTx(ctx, pgx.TxOptions{})
		if err != nil {
			return expired, err
		}
		var lotID, company, customer string
		var amount int
		err = tx.QueryRow(ctx, `SELECT id,company_id,customer_id,remaining_amount FROM bonus_lots
			WHERE status IN('pending','active') AND remaining_amount>0 AND expires_at<=now()
			AND ($1='' OR company_id=$1::uuid)
			ORDER BY expires_at,issued_at,id FOR UPDATE SKIP LOCKED LIMIT 1`, tenant).Scan(&lotID, &company, &customer, &amount)
		if errors.Is(err, pgx.ErrNoRows) {
			_ = tx.Rollback(ctx)
			return expired, nil
		}
		if err != nil {
			_ = tx.Rollback(ctx)
			return expired, err
		}

		var currentBalance int
		err = tx.QueryRow(ctx, `SELECT total_points FROM customers
			WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`, company, customer).Scan(&currentBalance)
		if err != nil {
			_ = tx.Rollback(ctx)
			return expired, err
		}
		debited := min(amount, max(currentBalance, 0))
		balance := currentBalance - debited
		if debited > 0 {
			_, err = tx.Exec(ctx, `UPDATE customers SET total_points=$3,updated_at=now()
				WHERE company_id=$1 AND id=$2`, company, customer, balance)
			if err != nil {
				_ = tx.Rollback(ctx)
				return expired, err
			}
		}
		if debited > 0 {
			var ledgerID string
			err = tx.QueryRow(ctx, `INSERT INTO bonus_ledger(company_id,customer_id,operation,amount,balance_after,description,idempotency_key)
				VALUES($1,$2,'expire',$3,$4,'Автоматическое сгорание бонусов',$5)
				ON CONFLICT(company_id,idempotency_key) DO NOTHING RETURNING id`, company, customer, debited, balance, "bonus-expiry:"+lotID).Scan(&ledgerID)
			if errors.Is(err, pgx.ErrNoRows) {
				_ = tx.Rollback(ctx)
				return expired, fmt.Errorf("bonus expiry ledger already exists for active lot %s", lotID)
			}
			if err != nil {
				_ = tx.Rollback(ctx)
				return expired, err
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE bonus_lots SET remaining_amount=0,status='expired',updated_at=now()
			WHERE id=$1 AND company_id=$2 AND status IN('pending','active') AND remaining_amount=$3`, lotID, company, amount)
		if err != nil || tag.RowsAffected() != 1 {
			_ = tx.Rollback(ctx)
			if err != nil {
				return expired, err
			}
			return expired, fmt.Errorf("bonus lot %s changed during expiry", lotID)
		}
		if err = tx.Commit(ctx); err != nil {
			return expired, err
		}
		expired++
	}
}

// bonusExpiryInterval — как часто сгорание доводится до баланса. Тратить
// просроченные баллы нельзя и без этой зачистки: ConsumeBonusLots отсеивает их
// по expires_at при списании. Интервал ограничивает лишь то, насколько долго
// показанный баланс и лента операций отстают от факта, поэтому час достаточен —
// сроки жизни измеряются днями.
const bonusExpiryInterval = time.Hour

// StartBonusExpiryWorker доводит сгорание баллов до баланса клиента.
//
// Зачистка expireBonusLots существовала и раньше, но вызывалась только вручную
// через POST /analytics/bonus-liability/expire. Вместе с тем, что IssueBonusLot
// не проставлял expires_at, это означало, что срок жизни баллов из настроек
// программы не действовал вовсе.
func StartBonusExpiryWorker(ctx context.Context, db *pgxpool.Pool) {
	run := func() {
		expired, err := expireBonusLots(ctx, db, "")
		if err != nil {
			slog.Error("bonus expiry worker failed", "error", err)
			return
		}
		if expired > 0 {
			slog.Info("bonus expiry worker swept", "lots", expired)
		}
	}
	go func() {
		run()
		ticker := time.NewTicker(bonusExpiryInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				run()
			}
		}
	}()
}

func (a *api) expireBonusLotsNow(w http.ResponseWriter, r *http.Request) {
	count, err := expireBonusLots(r.Context(), a.db, companyID(r))
	if err != nil {
		fail(w, 500, "BONUS_EXPIRY_FAILED", "Не удалось обработать сгорание бонусов")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]any{"expiredLots": count, "completedAt": time.Now().UTC()}})
}
