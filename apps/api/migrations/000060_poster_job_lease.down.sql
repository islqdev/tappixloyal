DROP FUNCTION IF EXISTS guard_poster_job(uuid,uuid,uuid,uuid);
DROP INDEX IF EXISTS integration_jobs_poster_lease_idx;
ALTER TABLE integration_jobs DROP COLUMN lease_expires_at, DROP COLUMN lease_token;
