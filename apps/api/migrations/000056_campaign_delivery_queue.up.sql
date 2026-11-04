ALTER TABLE campaign_recipients
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  ADD COLUMN max_attempts integer NOT NULL DEFAULT 3 CHECK(max_attempts BETWEEN 1 AND 10),
  ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN started_at timestamptz;

CREATE INDEX campaign_recipients_delivery_queue_idx
  ON campaign_recipients(available_at, id)
  WHERE status = 'queued';
