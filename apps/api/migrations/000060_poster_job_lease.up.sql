ALTER TABLE integration_jobs
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz;
CREATE INDEX integration_jobs_poster_lease_idx ON integration_jobs(lease_expires_at)
  WHERE status='processing' AND job_type LIKE 'poster_%';

-- These row locks fence the complete canonical-service transaction, including
-- its ledger/outbox writes. Reclaim, company blocking and connection disabling
-- cannot commit between this check and the canonical transaction's commit.
CREATE FUNCTION guard_poster_job(job uuid, token uuid, company uuid, connection uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM j.id FROM integration_jobs j
  JOIN integration_connections c ON c.id=j.connection_id AND c.company_id=j.company_id
  JOIN companies co ON co.id=j.company_id
  WHERE j.id=job AND j.lease_token=token AND j.company_id=company AND j.connection_id=connection
    AND j.status='processing' AND j.lease_expires_at>clock_timestamp()
    AND c.provider='poster' AND c.status IN ('active','degraded') AND c.deleted_at IS NULL
    AND co.status='active' AND co.deleted_at IS NULL
  FOR SHARE OF j,c,co;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Poster job ownership or access lost' USING ERRCODE='55000';
  END IF;
END $$;
