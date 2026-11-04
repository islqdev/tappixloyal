package httpapi

import (
	"testing"
)

func TestExpiredSubscriptionBlocksBackgroundBirthdayAndCampaignAutomation(t *testing.T) {
	f := newTenantGuestFixture(t)
	company, customer := f.companies[0], f.customers[0]
	f.exec(t, `UPDATE customers SET birthday=current_date,total_points=0 WHERE company_id=$1 AND id=$2`, company, customer)
	f.exec(t, `INSERT INTO campaign_automations(company_id,trigger_type,name,channel,subject,message,settings,is_active)
		VALUES($1,'birthday_bonus','Birthday','email','Birthday','Hello {{name}}, {{amount}}','{"bonusAmount":50}',true)`, company)
	f.exec(t, `UPDATE subscriptions SET status='active',current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, company)

	bonuses, err := processBirthdayBonuses(t.Context(), f.a.db, company)
	if err != nil {
		t.Fatal(err)
	}
	queued, err := processCampaignAutomations(t.Context(), f.a.db, company)
	if err != nil {
		t.Fatal(err)
	}
	var balance, ledger, runs int
	if err := f.a.db.QueryRow(t.Context(), `SELECT total_points,
		(SELECT count(*) FROM bonus_ledger WHERE company_id=$1 AND customer_id=$2 AND description='Бонус на день рождения'),
		(SELECT count(*) FROM campaign_automation_runs WHERE company_id=$1)
		FROM customers WHERE company_id=$1 AND id=$2`, company, customer).Scan(&balance, &ledger, &runs); err != nil {
		t.Fatal(err)
	}
	if bonuses != 0 || queued != 0 || balance != 0 || ledger != 0 || runs != 0 {
		t.Fatalf("expired subscription mutated automation state: bonuses=%d queued=%d balance=%d ledger=%d runs=%d", bonuses, queued, balance, ledger, runs)
	}
}

func TestCampaignAutomationQueuesBeforeDeliveryAndRechecksSubscription(t *testing.T) {
	f := newTenantGuestFixture(t)
	company, customer := f.companies[0], f.customers[0]
	f.exec(t, `UPDATE customers SET birthday=current_date WHERE company_id=$1 AND id=$2`, company, customer)
	f.exec(t, `INSERT INTO campaign_automations(company_id,trigger_type,name,channel,subject,message,settings,is_active)
		VALUES($1,'birthday_bonus','Birthday','email','Birthday','Hello {{name}}, {{amount}}','{"bonusAmount":50}',true)`, company)

	queued, err := processCampaignAutomations(t.Context(), f.a.db, company)
	if err != nil {
		t.Fatal(err)
	}
	var status string
	var attempts int
	if err := f.a.db.QueryRow(t.Context(), `SELECT status,attempt_count FROM campaign_automation_runs WHERE company_id=$1`, company).Scan(&status, &attempts); err != nil {
		t.Fatal(err)
	}
	if queued != 1 || status != "pending" || attempts != 0 {
		t.Fatalf("automation was not queued safely: queued=%d status=%s attempts=%d", queued, status, attempts)
	}

	f.exec(t, `UPDATE subscriptions SET status='active',current_period_ends_at=now()-interval '1 second' WHERE company_id=$1`, company)
	if err := processNextCampaignAutomationDelivery(t.Context(), f.a.db); err != nil {
		t.Fatal(err)
	}
	var sentEvents int
	if err := f.a.db.QueryRow(t.Context(), `SELECT status,attempt_count,
		(SELECT count(*) FROM customer_events WHERE company_id=$1 AND customer_id=$2 AND event_type='campaign.sent')
		FROM campaign_automation_runs WHERE company_id=$1`, company, customer).Scan(&status, &attempts, &sentEvents); err != nil {
		t.Fatal(err)
	}
	if status != "skipped" || attempts != 1 || sentEvents != 0 {
		t.Fatalf("delivery bypassed subscription recheck: status=%s attempts=%d sentEvents=%d", status, attempts, sentEvents)
	}
}
