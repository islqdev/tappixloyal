# Security and Data Protection Audit: 2026-10-20

Status: local verification, not production approval or a guarantee against all
attacks. No deployment, commit, push, real provider delivery or paid model call.
Existing client records were not deleted, corrected or debited. Dates use Almaty.

## Reproduced and fixed

1. **High: cross-company control of a shared employee identity.** A company owner
   could replace an employee's global email/password even when that user was also
   a member of another company. The changed credentials could authorize that
   other membership. PATCH and DELETE now reject shared identities with 409,
   including suspended foreign memberships. A user row lock serializes the check
   with new membership FK insertions. This is a conservative restriction, not a
   complete membership-scoped employee management UI.
2. **High: revoked guest channels retained access.** Sessions authenticated through
   Telegram or verified email continued reading their original card and refreshing
   after the binding was removed. Sessions now pin the provider, identity and
   verification timestamp; both access and refresh validate the binding. Relinking
   the same identity cannot revive the earlier session. Pre-fix proof-bearing
   sessions without a binding version must log in again. Single-card sessions
   without a channel proof remain single-card; they do not inherit wallet access.
3. **Medium: employee reactivation revived old sessions.** Blocking an employee
   now increments the durable authentication epoch in the same transaction as
   updating user and membership status. Reactivation requires a fresh login.
   Employee archival also increments the epoch. Membership write errors now roll
   back the whole operation instead of being ignored.
4. **Backup verification coverage.** The production restore verifier now also
   compares canonical row hashes and counts for `bonus_ledger`,
   `customer_wheel_spins` and `files`, bringing the comparison to 17 tables.
   Metadata validation is not a backup of file contents.

Regression tests failed on the original behavior and passed after the fixes.
Additional tests cover email replacement, legacy proof rejection, fresh login and
single-card access. Updating branch assignment now locks and checks the owning
company's nondeleted branch inside the employee transaction.

## Runtime and backups

- With owner approval, stopped only the old `tappix` Compose stack. PostgreSQL,
  Redis, Mailpit, API and proxy no longer publish that stack's ports. Containers
  and persistent volumes remain intact. Preview on `http://localhost:19088/welcome`
  and the separate QA stack were left running. Saved old container port mappings
  are still unsafe: recreate from reviewed configuration before restarting.
- The previous local database backup and migration 000053 up/down/up drill are
  recorded in `predeploy-check-2026-10-20.md`.
- Archived the stopped old stack's upload volume read-only into
  `backups/predeploy-20261020/uploads-20261020.tar`, with a SHA-256 sidecar and
  private file permissions. Restored into an isolated, disposable tmpfs and
  matched all source file SHA-256 hashes (2 files). Nothing was restored over the
  original volume. This archive is not a synchronized database/files snapshot and
  is not an automatic offsite backup.
- A fresh synthetic stack using newly built API/web images passed the mobile
  registration, employee visit, reward and platform-activity browser journey.
  The API was then stopped, a database snapshot and dump taken, and an isolated
  restore compared against all 17 fingerprints. `sourceCompared: true`.
- Evidence: `artifacts/tappix-launch-live-5c569b19-617b-46fc-badb-d5487eafe78f/`
  (`manifest.json`, `workflow.json`, `backup-restore.json`, browser screenshots).
  The script removed all its test containers and networks without cleanup errors.

## Verification

- Full Go suite: 615 passing tests/subtests; only opt-in summary performance test
  skipped. Additional final focused run: 36 passing tests/subtests, overlapping
  the full suite and including the subsequently added email/legacy regression.
- An initial full run set `PAID_EGRESS_ENABLED=false`, which prevented tests from
  reaching their local HTTP/SMTP mocks. Rerun used a Docker internal network with
  no Internet route and no real provider credentials. No deployment setting was
  changed. The wallet test now expects 401, not 403, for an invalidated session.
- Frontend unit suite: 43 files, 347 tests pass. Production build, lint, design
  tokens and cascade checks pass. API and web Docker images built successfully.
- Deployment-security tests: 178 pass, 1 opt-in real-restic integration skipped.
- Monitoring: configuration and rule checks pass; synthetic outage/recovery and
  backup alerts produce FIRING/RESOLVED to a mocked Telegram endpoint. This does
  not verify real delivery, a production outage or independent monitoring uptime.
- `npm audit`: zero reported vulnerabilities at the time of this run.
- Gitleaks 8.30.1: no findings across 153 reachable Git commits (`--all`), a
  snapshot of tracked/unignored working files, and public `.next/static` output.
  Ignored secrets/backups, GitHub permissions, unreachable Git objects, CI logs,
  already-published archives and real provider credentials were not certified.
- `git diff --check` and local Compose network tests pass.
- `govulncheck` 1.9.0 against Go 1.26.9 and 12 modules: zero findings in
  imported packages or reachable symbols. Module-level warning
  [GO-2026-5932](https://pkg.go.dev/vuln/GO-2026-5932) concerns the unused
  `golang.org/x/crypto/openpgp` package; do not interpret it as a confirmed
  exploitable path in Tappix. The module is still needed for other packages.

## Remaining blockers and limitations

Follow-up on the same date: items 2 and 3 below describe the state at the end of
this original audit. The subsequent implementation adds coordinated database/file
bundles and durable company epochs; see [full-backups.md](runbooks/full-backups.md)
and [company session revocation](company-session-revocation-2026-10-20.md).
Combined restore testing passed locally. External storage/timer activation and
deployment are still pending; migration 54 is now required with the new API.

1. New code is not deployed to the existing preview/QA databases or a production
   server. Migration 000053 must precede the updated API. Do not roll back to an
   API that lacks durable MFA/session revocation. Older guest channel sessions
   will require reauthentication after the update.
2. Production backups currently cover the database only. Schedule coordinated
   database and upload-volume snapshots, encrypted offsite retention, failure
   alerts and a combined restore drill before accepting irreplaceable data. A
   private local tar on this laptop does not protect against losing the laptop.
3. Company-level blocking remains an access suspension, not durable revocation of
   every prior company session: `adminUpdateCompanyStatus` updates status/audit,
   while session validation checks current active status. Reactivation may permit
   pre-block sessions again. This is a code-review finding, not a new end-to-end
   reproducer. Do not use temporary company blocking as compromise remediation;
   add a company session epoch and dedicated tests before relying on that policy.
4. No production host/domain exists. External ports, TLS, origin bypass, external
   DDoS controls, hosting cost caps and offsite restoration remain unverified.
   Source limits and tests cannot prove resistance to arbitrary DDoS attacks.
5. Rotate the Telegram token previously disclosed in chat and any other disclosed
   credential. Rotation was not verified. Do not paste replacement secrets into
   chat or commit them. A clean source scan does not make an exposed token safe.
6. Approved documents and real operator details remain absent. Keep production
   registration's draft-document gate closed. Real Telegram/email recovery and
   multicard workflows still need an isolated real-provider acceptance test.
7. No full browser matrix, race-detector run, load test, external penetration test
   or cross-model review was completed. Claude CLI was available but logged out;
   the owner declined paid review. Subagent findings were checked against code
   and reproduced locally, not treated as independent expert certification.

## Relevant code

- `apps/api/internal/httpapi/operations.go`
- `apps/api/internal/httpapi/auth_sessions.go`, `auth.go`
- `apps/api/internal/httpapi/employee_security_test.go`
- `apps/api/internal/httpapi/guest_session_security_test.go`
- `apps/api/internal/httpapi/guest_wallet_cards_test.go`
- `infrastructure/scripts/verify-production-backup.mjs` and its test

Temporary execution logs use `/tmp/tappix-audit-20261020-*`; they are local
evidence, not published artifacts. Backups remain ignored by Git.
