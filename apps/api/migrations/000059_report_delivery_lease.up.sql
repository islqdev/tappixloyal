ALTER TABLE report_runs
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN delivery_config jsonb,
  ADD COLUMN delivery_data jsonb,
  ADD COLUMN delivered_recipients jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX report_runs_lease_idx ON report_runs(lease_expires_at)
  WHERE status='processing';

COMMENT ON COLUMN report_runs.delivered_recipients IS
  'Acknowledged recipient event IDs retained across automatic retries. SMTP acceptance followed by a crash before acknowledgment can still duplicate mail; webhook receivers must deduplicate event IDs.';
