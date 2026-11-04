package httpapi

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var campaignEmailSend = sendEmailWithTimeout
var campaignTelegramSend = telegramSendMessage

type queuedCampaignDelivery struct {
	id, companyID, campaignID, customerID string
	recipient, channel, subject, body     string
	companyName, customerName             string
	attempt, maxAttempts                  int
}

func claimCampaignDelivery(ctx context.Context, db *pgxpool.Pool) (queuedCampaignDelivery, bool, error) {
	_, _ = db.Exec(ctx, `UPDATE campaign_recipients SET status='queued',available_at=now(),started_at=NULL
		WHERE status='processing' AND started_at<now()-interval '15 minutes' AND attempts<max_attempts`)
	_, _ = db.Exec(ctx, `UPDATE campaign_recipients SET status='failed',error='delivery lease expired',started_at=NULL
		WHERE status='processing' AND started_at<now()-interval '15 minutes' AND attempts>=max_attempts`)

	var item queuedCampaignDelivery
	err := db.QueryRow(ctx, `WITH candidate AS (
		SELECT r.id,r.company_id,r.campaign_id,r.customer_id,r.recipient,r.attempts+1 AS attempt,r.max_attempts,
			c.channel,c.subject,c.body,co.name AS company_name,trim(cu.first_name||' '||cu.last_name) AS customer_name
		FROM campaign_recipients r
		JOIN marketing_campaigns c ON c.id=r.campaign_id AND c.company_id=r.company_id
		JOIN companies co ON co.id=r.company_id
		JOIN customers cu ON cu.id=r.customer_id AND cu.company_id=r.company_id
		WHERE r.status='queued' AND r.available_at<=now() AND c.status='sending'
		ORDER BY r.available_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1
	), claimed AS (
		UPDATE campaign_recipients r SET status='processing',attempts=candidate.attempt,started_at=now(),error=NULL
		FROM candidate WHERE r.id=candidate.id RETURNING r.id
	)
	SELECT candidate.id,candidate.company_id,candidate.campaign_id,candidate.customer_id,candidate.recipient,
		candidate.channel,candidate.subject,candidate.body,candidate.company_name,candidate.customer_name,candidate.attempt,candidate.max_attempts
	FROM candidate JOIN claimed ON claimed.id=candidate.id`).Scan(
		&item.id, &item.companyID, &item.campaignID, &item.customerID, &item.recipient,
		&item.channel, &item.subject, &item.body, &item.companyName, &item.customerName, &item.attempt, &item.maxAttempts)
	if err == pgx.ErrNoRows {
		return queuedCampaignDelivery{}, false, nil
	}
	return item, err == nil, err
}

func processCampaignDelivery(ctx context.Context, db *pgxpool.Pool) (bool, error) {
	item, found, err := claimCampaignDelivery(ctx, db)
	if err != nil || !found {
		return found, err
	}
	if !subscriptionAllowsMutations(ctx, db, item.companyID) {
		if _, err = db.Exec(ctx, `UPDATE campaign_recipients SET status='failed',error='subscription inactive',started_at=NULL WHERE id=$1 AND status='processing'`, item.id); err != nil {
			return true, err
		}
		return true, finishCampaignDelivery(ctx, db, item.campaignID)
	}

	message := strings.ReplaceAll(item.body, "{{name}}", item.customerName)
	deliveryCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	if item.channel == "telegram" {
		chatID, parseErr := strconv.ParseInt(item.recipient, 10, 64)
		if parseErr != nil {
			err = parseErr
		} else {
			err = campaignTelegramSend(deliveryCtx, telegramAPIBase, os.Getenv("TELEGRAM_BOT_TOKEN"), chatID, item.companyName+"\n"+item.subject+"\n\n"+message, nil)
		}
	} else {
		err = campaignEmailSend(deliveryCtx, item.recipient, item.subject, message)
	}

	if err == nil {
		_, err = db.Exec(ctx, `UPDATE campaign_recipients SET status='sent',error=NULL,sent_at=now(),started_at=NULL WHERE id=$1 AND status='processing'`, item.id)
	} else if item.attempt < item.maxAttempts {
		delaySeconds := item.attempt * item.attempt * 30
		_, err = db.Exec(ctx, `UPDATE campaign_recipients SET status='queued',error=$2,available_at=now()+make_interval(secs=>$3),started_at=NULL WHERE id=$1 AND status='processing'`, item.id, campaignDeliveryError(err), delaySeconds)
	} else {
		_, err = db.Exec(ctx, `UPDATE campaign_recipients SET status='failed',error=$2,started_at=NULL WHERE id=$1 AND status='processing'`, item.id, campaignDeliveryError(err))
	}
	if err != nil {
		return true, err
	}
	return true, finishCampaignDelivery(ctx, db, item.campaignID)
}

func campaignDeliveryError(err error) string {
	if err == nil {
		return ""
	}
	message := strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' || r == 0 {
			return ' '
		}
		return r
	}, err.Error())
	if !utf8.ValidString(message) {
		return "delivery failed"
	}
	if len(message) > 300 {
		message = message[:300]
	}
	return message
}

func finishCampaignDelivery(ctx context.Context, db *pgxpool.Pool, campaignID string) error {
	command, err := db.Exec(ctx, `WITH totals AS (
		SELECT count(*) FILTER(WHERE status IN('queued','processing')) pending,
			count(*) FILTER(WHERE status='sent') sent,
			count(*) FILTER(WHERE status='failed') failed
		FROM campaign_recipients WHERE campaign_id=$1 AND experiment_group='treatment'
	)
	UPDATE marketing_campaigns c SET sent_count=totals.sent,failed_count=totals.failed,
		status=CASE WHEN totals.pending>0 THEN 'sending' WHEN totals.failed=0 THEN 'sent'
			WHEN totals.sent>0 THEN 'partial' ELSE 'failed' END,
		sent_at=CASE WHEN totals.pending=0 THEN now() ELSE NULL END
	FROM totals WHERE c.id=$1`, campaignID)
	if err != nil {
		return err
	}
	if command.RowsAffected() != 1 {
		return fmt.Errorf("campaign delivery aggregate missing")
	}
	return nil
}

// StartCampaignDeliveryWorker runs a bounded number of deliveries and never
// performs network I/O in an API request goroutine.
func StartCampaignDeliveryWorker(ctx context.Context, db *pgxpool.Pool) {
	const workers = 2
	for range workers {
		go func() {
			ticker := time.NewTicker(time.Second)
			defer ticker.Stop()
			for {
				processed, err := processCampaignDelivery(ctx, db)
				if err != nil {
					slog.Error("campaign delivery worker failed", "error", err)
				}
				if processed {
					continue
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		}()
	}
}
