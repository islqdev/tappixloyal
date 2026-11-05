-- Stop/drain lease-aware workers before downgrading.
DROP INDEX IF EXISTS webhook_deliveries_lease_idx;
ALTER TABLE webhook_deliveries DROP COLUMN lease_token, DROP COLUMN lease_until;
