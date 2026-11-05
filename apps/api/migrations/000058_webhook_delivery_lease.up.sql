ALTER TABLE webhook_deliveries
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_until timestamptz;

-- Stop/drain pre-lease workers before upgrading: old binaries do not fence
-- completions. Count their abandoned in-flight attempt and allow reclamation.
UPDATE webhook_deliveries
SET attempts=least(attempts+1,max_attempts),lease_until=now()
WHERE direction='outbound' AND status='processing';

CREATE INDEX webhook_deliveries_lease_idx ON webhook_deliveries(lease_until)
  WHERE direction='outbound' AND status='processing';
