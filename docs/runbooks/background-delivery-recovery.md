# Recovering background deliveries

Migrations 58 (outbound webhooks) and 59 (scheduled reports) are additive. Deploy
them together with their matching workers. Old workers ignore leases and must not
run alongside the new version.

## Rollout

1. Take and verify a coordinated database/upload backup. Retain the current images
   and separate recovery keys. Check pending/processing queue counts and failures.
2. Drain and stop **all API instances that run integration or report workers**.
   Do not migrate with an old worker still sending or perform a mixed-version
   rolling deployment.
3. Apply migrations 58 and 59 transactionally, recording each migration only after
   success. Start the matching release and verify health and schema version.
4. With synthetic recipients, verify ordinary success, a failed recipient retry,
   and recovery of a stopped worker. Inspect persisted attempts and status; never
   test recovery by killing an instance handling real client deliveries.

Webhooks have a 30-second execution budget, a five-second finalization budget and
a 45-second lease. Every claim consumes an attempt, including a process crash.
Expired claims can be recovered; exhausted claims become terminal. A completion
requires the current ownership token and a live lease for the same tenant and
endpoint. Blocked/deleted companies cannot claim outbound deliveries.

Reports have renewable 30-second leases, five-second renewal and a five-minute
attempt deadline, with at most three attempts. A dedicated PostgreSQL session
holds the ownership lock; budget **one additional DB connection per active report
worker**, outside its normal pgxpool. Closing or losing that session releases the
lock. Even a one-connection work pool can load data and finalize the report.
Snapshots and acknowledged recipient IDs persist across retries.

## Delivery guarantees and rollback

Both mechanisms can repeat an external effect if a receiver accepts a request
before its acknowledgment is durably recorded. Receivers must deduplicate the
stable event/idempotency ID. SMTP has no corresponding transaction with our
database; a crash after SMTP acceptance can duplicate a message. A successful
per-recipient acknowledgment prevents intentional resend on later report attempts.

Stop all workers before an application rollback. Keep the additive schema and
acknowledgment records until an operator has reviewed queued/in-flight work.
Do not blindly downgrade to a worker that ignores the new ownership or recipient
records, clear processing rows, or replay a failed delivery: external sends cannot
be undone by restoring the database. Migration down files are for controlled
disposable rollback tests, not an automatic production recovery procedure.

Local regression evidence includes concurrent claims, stale completions, bounded
attempts, actual webhook process termination, report session loss, long delivery,
SMTP timeout/cancellation, tenant checks and report pool saturation. This does not
prove availability of the future VPS or exactly-once behavior at third parties.
