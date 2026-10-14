# Pilot preparation: 2026-10-09

Status: local safeguards and isolated verification, **not production approval**.
No server purchased, firewall changed, production deployed, registry release
published, remote backup uploaded, or paid guest message sent during this work.
Existing user data and real credentials were not changed.

## Implemented

- Production deployment and rollback validate resolved Compose networking before
  mutation: only Caddy TCP 80/443 may be published; database/API/monitoring ports,
  host networking, privileged services and Docker socket mounts are refused.
  This checks Compose, not the provider firewall or a separately hosted database.
- Application images require repository digests; release identity, clean checkout,
  verified database TLS, internal health and public HTTPS health are checked.
  Rollback never reverses migrations and requires explicit schema compatibility
  confirmation. Real previous-image rollback remains untested.
- Image publication depends on reusable CI and records immutable image references.
  The GitHub workflow itself was not run. Digests alone do not prove provenance.
- Offsite backup is explicit opt-in, encrypted with restic, and fails on missing
  upload/snapshot confirmation. Upload failure preserves local dumps. Credentials
  stay out of command arguments; no automatic repository init/prune is performed.
  Coverage is PostgreSQL only, not uploaded files or other persistent volumes.
- Reward notice entrance now slides without fading its text below readable
  contrast. Browser regression tests cover the animation and reduced motion.
- Authentication-denial browser checks wait for a verified rate-limit cooldown
  and still require authorization rejection; HTTP 429 is not treated as success.

## Evidence

- Final deployment-security suite: 145 passed, zero failed, one optional
  real-restic integration skipped (146 total, 57.2 seconds). The default suite
  uses synthetic restic fixtures; it does not prove remote storage access.
  A prior combined run encountered laptop-sleep timeouts; the final run used
  `caffeinate -i npm run test:deployment-security`, preserving all assertions.
- Shell syntax, Git whitespace checks, workflow YAML parsing, design-token and
  cascade checks passed. These do not replace a Linux/systemd or GitHub CI run.
- API and web Docker builds succeeded. Exact candidate image IDs and timestamps:
  `artifacts/tappix-launch-live-6b7c7e9a-2cf9-4bd6-a075-1874e13e6eca/manifest.json`.
- All 15 browser tests passed, including real isolated API workflow, desktop/mobile
  public pages, RU/KK light/dark rewards, reduced motion, anonymous-access denial,
  invalid login and CSP blocking of untrusted inline script.
- Database restore compared counts and content hashes across 14 tables, including
  visits, rewards and audit records. Four tables were empty in this fixture; this
  is not exhaustive recovery coverage. See the same run's `backup-restore.json`.
  All owned containers/networks were cleaned up.
- Frontend unit tests: 345 passed across 43 files. ESLint: zero errors, five
  existing internal-navigation warnings; no suppressions added.
- Identity checks: four backend tests plus six subtests passed without skips on
  disposable PostgreSQL/Redis. Scope includes recovery identity rechecking and
  verified-channel multicard isolation. Evidence:
  `artifacts/tappix-identity-0b747934-8371-4cd3-b2b6-982cb6901f7a/closure.json`.
- The browser fixture uses development registration and synthetic identities.
  It does not validate production legal approval or real SMTP/Telegram delivery.
- Real alert delivery was exercised in the earlier disposable outage/recovery
  drill: `artifacts/tappix-alert-drill-b8b8901d-0128-4ecd-8073-1ea5b820f98b/result.json`.
  This is not continuously running external monitoring of a production host.

## Still Required Before Customers

1. Select host/domain/offsite storage within the stated 10,000 KZT monthly budget.
   Check actual prices, storage/egress charges and spending controls before buying.
2. Configure IPv4/IPv6 firewall, private PostgreSQL/Redis, HTTPS and external edge
   protection. Restrict origin access and configure trusted proxy/client IP handling
   together; application rate limits do not provide volumetric DDoS protection.
3. Provision remote encrypted backup storage and credentials, run a real upload,
   restore the deployed system into isolation, and add uploaded-file coverage.
   Enable the timer only after verification. Keep decryption recovery material
   separately and alert on stale/failed backups.
4. Rotate the ops bot token previously shared in chat. Verify independent external
   monitoring, outage/recovery notification and access from the intended operator.
5. Configure and test guest Telegram/webhook and email end to end: failed delivery,
   recovery after phone change, verified account linking and rejected unverified
   linking. Ops alert delivery does not establish guest identity-channel readiness.
6. Approve operator details and legal texts. Production registration remains closed
   while its consent documents are draft. Do not disable this gate for a pilot.
7. Review and commit a scoped release, run full CI, retain image provenance and
   rehearse actual previous-digest rollback against the current schema. Local
   scripted deployment tests use fake commands, not a real host rollback.

## Limited Pilot

After those gates, use 2-3 consenting establishments. Observe an employee issuing
the first visit and reward without coaching; verify duplicate-request handling,
owner analytics and help requests. Record onboarding/support time and ask for an
actual paid continuation decision after use. These are proposed experiment steps,
not evidence of demand or a revenue forecast.

## Follow-up: Release Credential Boundary

Two misconfiguration paths were reproduced with failing synthetic tests and fixed:
an accidental migration URI in the runtime env file, and reuse of the runtime DB
role with a different password/URI spelling. The gate also refuses migrations
targeting a different database endpoint and query-based identity overrides.
This is preventive release validation, not evidence that credentials leaked or
that a deployed database was compromised. Real DB roles/credentials were untouched.
Production grants, host/network controls and real provider tests remain pending.
Follow-up verification: 22 focused tests passed after the fixes (18 failed on
the pre-fix implementation). The full deployment-security suite then passed
164 tests, with zero failures and one optional real-restic test skipped, in
53.0 seconds. This supersedes the earlier 145-test result above. The Compose
env-file regression uses real `docker compose config` with a disposable synthetic
file; it does not start or alter application containers. Whitespace checks passed.

## Follow-up: Backup Monitoring

The scheduled backup now records start/completion and retains the last confirmed
success across failures. Local-only success never refreshes offsite success.
Status updates are atomic, use fixed numeric fields and run under the backup lock.
Invalid monitoring state fails the job before a dump rather than silently losing
observability. Pre-lock setup errors are covered by missing/stale state, not an
immediate failure event.

Production Compose includes a digest-pinned textfile exporter (64 MiB memory limit,
0.1 CPU limit) with only the dedicated status directory mounted read-only. It has
no published ports, privileged mode, host networking or Docker socket access.
Existing Prometheus/Alertmanager handle failure, stale local/offsite backup,
unfinished run and unavailable monitoring alerts. The required directory must be
provisioned before deployment; the timer and real sends were not enabled locally.

Daily-job defaults: error after 2 minutes; freshness limit 36 hours with a 15-minute
alert duration; unfinished job after 4 hours plus 5 minutes. These are proposed
operating thresholds, not proof of a production recovery objective. Actual Linux
systemd execution, production remote backup/restore and real alert delivery for
these new rules still require a deployment drill. Database-only backup scope is
unchanged; uploaded files are not yet covered.

Verification: deployment-security finished with 173 passed, zero failed and one
optional restic test skipped (174 total, 52.9 seconds). Monitoring's two additional
tests passed: nine Prometheus rule scenarios and the real pinned exporter against
temporary state. Existing monitoring config/probe tests also passed, including
backup failure and resolution messages delivered to a Telegram mock. No new real
Telegram message was sent. Shell syntax and whitespace checks passed; disposable
backup exporter containers were removed. No production service/timer was enabled.

## Operating Instructions

- [Network and origin protection](runbooks/production-network.md)
- [Offsite backups](runbooks/offsite-backups.md)
- [Release and rollback](runbooks/release-and-rollback.md)
- [Alerts](runbooks/tappix-alerts.md)
- [Production checklist](stage-4-production-runbook.md)
