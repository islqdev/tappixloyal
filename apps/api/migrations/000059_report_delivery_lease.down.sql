DROP INDEX IF EXISTS report_runs_lease_idx;
ALTER TABLE report_runs
  DROP COLUMN delivered_recipients,
  DROP COLUMN delivery_data,
  DROP COLUMN delivery_config,
  DROP COLUMN lease_expires_at,
  DROP COLUMN lease_token;
