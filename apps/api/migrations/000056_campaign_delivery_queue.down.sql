DROP INDEX IF EXISTS campaign_recipients_delivery_queue_idx;

ALTER TABLE campaign_recipients
  DROP COLUMN IF EXISTS started_at,
  DROP COLUMN IF EXISTS available_at,
  DROP COLUMN IF EXISTS max_attempts,
  DROP COLUMN IF EXISTS attempts;
