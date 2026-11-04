DROP INDEX IF EXISTS campaign_automation_runs_delivery_idx;

UPDATE campaign_automation_runs
SET status='failed',started_at=NULL,error=coalesce(error,'Delivery interrupted during rollback')
WHERE status='processing';

ALTER TABLE campaign_automation_runs
  DROP COLUMN IF EXISTS started_at,
  DROP CONSTRAINT IF EXISTS campaign_automation_runs_status_check;

ALTER TABLE campaign_automation_runs
  ADD CONSTRAINT campaign_automation_runs_status_check
  CHECK(status IN ('pending','sent','failed','skipped'));
