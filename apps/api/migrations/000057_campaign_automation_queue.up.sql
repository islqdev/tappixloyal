ALTER TABLE campaign_automation_runs
  DROP CONSTRAINT IF EXISTS campaign_automation_runs_status_check;

ALTER TABLE campaign_automation_runs
  ADD CONSTRAINT campaign_automation_runs_status_check
  CHECK(status IN ('pending','processing','sent','failed','skipped'));

ALTER TABLE campaign_automation_runs
  ADD COLUMN IF NOT EXISTS started_at timestamptz;

CREATE INDEX IF NOT EXISTS campaign_automation_runs_delivery_idx
  ON campaign_automation_runs(status,next_attempt_at,created_at)
  WHERE status IN ('pending','failed','processing');
