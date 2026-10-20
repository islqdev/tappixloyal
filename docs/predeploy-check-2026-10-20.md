# Predeployment Check: 2026-10-20

Status: local preparation only. The owner confirmed that no production server is
available yet. Nothing was deployed, pushed, or merged; production registration
remains blocked by draft documents. No real outbound delivery was triggered.

## Read-only legacy audit

`infrastructure/scripts/legacy-security-audit.sql` uses a read-only transaction
and a 20-second statement timeout. It returns aggregates, not credentials or PII.

| Local database | Active companies | Active guests | Foreign employee branches | Wheel attempts less than 7 days apart | Active file bytes | Queued notifications/reports |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| tappix | 181 | 100 | 0 | 0 | 23,290 | 1 / 0 |
| tappixpr20260928 | 3 | 131 | 0 | 0 | 0 | 0 / 0 |
| tappixqa20260926 | 3 | 23 | 0 | 0 | 0 | 0 / 0 |

No customer records, employees, visits or bonuses were removed or adjusted.
These are three distinct local databases, not a production audit. In particular,
the old main database still has 181 companies: do not confuse it with the cleaned
three-company preview database. The remaining queued notification was not resent.
All three existing databases lack `users.auth_epoch`; new API images require
migration 000053 before startup.

## Backup and migration drill

The private local archive
`backups/predeploy-20261019/tappix-20261018T201714Z.sql.gz` was created in the
previous preparation step with mode 0600 and a SHA-256 sidecar. The local restore
verifier checked 79 tables and counts in 11 critical tables.

A fresh archive was also created on 2026-10-20 (Almaty):
`backups/predeploy-20261020/tappix-20261019T194222Z.sql.gz`.
Its checksum and isolated restore passed with 79 tables and matching counts in
the same 11 critical tables. Archives remain private and outside Git.

On 2026-10-20 this archive was restored again into a disposable PostgreSQL
container, database `restore_drill_20261020`, not into any existing application DB.
Migration 000053 was applied, reversed and applied again successfully.
Before/after counts: 2,089 users, 298 visits, 72 rewards, 254 ledger entries,
2 wheel entries, 79 tables. Existing users received epoch 0.

This proves SQL migration reversibility on that local snapshot, not an application
rollback or an offsite restore. Never roll production back to a binary lacking
durable MFA revocation; the existing rollback script rejects such targets.
An approved compatible image, registry digests, fresh backup and deployment host
are still required. Restore drills do not justify publishing a local demo database.

## Implemented protections

- Aggregate upload byte/count quotas, checked in the same transaction as metadata
  insertion. Concurrent replicas share a PostgreSQL lock. Rejected uploads do not
  create stored files. Failed physical deletion does not release the quota.
- Customer CSV row/byte/time bounds and distributed concurrency admission.
  Oversized exports return an error rather than a silently truncated CSV.
- Bounded report queue across companies and per tenant, including processing jobs.
  Idempotent retries return the existing job. A full queue does not advance a due
  schedule; the worker retries later. Reports accept at most 20 recipients, and
  the delivery guard also covers previously saved schedules.
- Atomic campaign draft-to-sending claim. The reproducer previously returned two
  successful HTTP responses for simultaneous requests; now exactly one can start.
  Paid delivery was disabled throughout the reproducer.
- Private permissions on new local database archives and expanded restore counts.
- Production example migration version updated to 53, with resource-limit defaults.

See `runbooks/traffic-and-spending.md` for defaults and remaining limitations.

## Verification

- Reproduction tests failed before upload/export/queue/fanout/campaign fixes.
- Full Go suite with disposable PostgreSQL and Redis: 608 passing tests/subtests
  after the final change; only opt-in `TestSummaryPerformance` skipped.
- Deployment-security suite: 177 passed, 1 opt-in real-restic test skipped.
  Fake-command deployment/rollback tests are not real server deployment evidence.
- Isolated backup restore and 000053 up/down/up succeeded.
- Local network configuration test passed; `git diff --check` passed.
- Browser E2E and real provider delivery were not run for these backend changes.
- The Go race detector and load/performance testing were not run in this task.

## Outstanding launch blockers

1. No production domain/server. External port, HTTPS, DDoS, origin firewall,
   real server outage/recovery and offsite restore checks cannot be completed.
2. Follow-up: the old local `tappix` stack was stopped with owner approval;
   containers and volumes were preserved. Its saved port bindings still include
   all interfaces. Recreate it with reviewed loopback-only configuration before
   restarting; do not use `docker start` on the old containers. Preview on 19088
   was not stopped. Internet reachability was never tested.
3. Paid egress has a kill switch, not a monetary ledger. Provider budgets,
   pre-send cost reservations, hosting/traffic hard caps, and disabled auto-top-up
   still need configuration. No new paid access was enabled here.
4. File quotas exclude orphan files and backups; queue limits exclude completed
   artifacts/history. Filesystem quotas, retention and reconciliation remain.
5. Real operator details and approved documents were not supplied. The registration
   legal version is still `2026-09-14-draft-1`; the production gate must stay closed.
6. Previously exposed credentials must be rotated before launch. Their rotation
   was not verified in this task; no secret values are reproduced in this report.

See [the follow-up audit](security-audit-2026-10-20.md) for the subsequent session
fixes, broader test run, source-secret checks and upload backup verification.

Later follow-up: the production example now requires migration 54. Durable company
session revocation and a coordinated full-backup tool were added and tested on
disposable resources. See [company sessions](company-session-revocation-2026-10-20.md)
and [full backups](runbooks/full-backups.md). External storage is not provisioned;
no backup timer, paid sending or production deployment was activated.
