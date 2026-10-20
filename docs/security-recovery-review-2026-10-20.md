# Security and recovery follow-up, 2026-10-20

Scope: additional application access checks, report delivery/download, cookie
mutation protection, existing tenant/MFA/session regression suites, and recovery
after loss of hosting/domain. This is a bounded source review and isolated test
run, not a claim that every vulnerability or every page has been audited.

At the time of this source review, no production host/domain/storage existed. No deployment, purchase, paid model
review, real provider delivery, commit or push was performed. Existing preview and
QA data were not modified. Their running application images were not replaced.

Subsequent local deployment and real notification verification are recorded in
[the stand update report](local-stand-update-2026-10-20.md). The earlier results
below describe the source-review run, not the current deployment status.

## Reproduced and corrected in source

1. Signed report downloads survived company blocking, archiving and soft deletion,
   and remained usable after reactivation. Reproduced with synthetic report bytes
   via the real HTTP router. Signatures now bind the report ID, expiry and durable
   company auth epoch (migration 54), using a new signature namespace. Downloads
   require an active, non-deleted company and matching epoch, and use private
   no-store caching. Missing/altered epoch fails. Old-format links intentionally
   stop working; owners must generate/send a new report link after deployment.
2. Report generation and outgoing delivery did not gate on company restriction.
   Queue insertion, due schedule selection, worker claim, report data load and
   delivery entry now check company eligibility. Existing queued jobs are paused
   while restricted, not silently deleted. Reactivation may resume them. This is
   not a recall mechanism for bytes already downloaded or messages already sent;
   an external send already in flight cannot be undone by changing company status.
3. CSV reports included formula-like company names unchanged, despite the CRM
   export already having an escaping helper. Reports now use the same helper.
   Tests cover formula prefixes and leading whitespace. XLSX already uses inline
   string cells. Spreadsheet import settings still affect CSV interpretation;
   XLSX typed strings are preferable when importing untrusted text.
4. Any nonempty Authorization header skipped CSRF checks, while authentication
   could fall back to cookies for a non-Bearer header. Cookie-bearing mutations
   now require the audience's CSRF token even with an Authorization header.
   Cookie-free token API clients remain supported. Tests cover guest, admin and
   refresh routes. This reproduces a middleware bypass, not a proven browser
   account takeover: browser origin/CORS/SameSite conditions also matter.

Tests were added before fixes and failed on the original behavior. Relevant code:
`apps/api/internal/httpapi/reports.go`, `reports_security_test.go`, `security.go`,
`security_test.go`, and `paid_egress_test.go`. Provider transport tests remain
independent of the database; integration tests cover the company eligibility gate.
The paid-egress switch still blocks email/WhatsApp before database/provider access.
CSRF review reference: [OWASP prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html),
checked 2026-10-20.

## Recovery preparation

- Added `npm run check:recovery -- /private/operator/recovery-plan.json` and a
  non-secret example. Unknown, missing, stale or future evidence blocks readiness;
  renewal dates warn within 14 days and block at expiry. The tool reports operator
  attestations explicitly and does not impersonate provider verification.
- Added [server/domain loss recovery procedure](runbooks/lost-server-or-domain.md):
  independent accounts, encryption keys, images/configuration, offline copy,
  payment reminders, fresh sessions, domain cutover and review of restored queues
  and revoked/deleted identities before exposing restored data.
- The current unconfigured example returns exit 2 / blocked, as intended. No
  successful external backup or paid-until dates were fabricated.

## Verification

| Check | Result |
| --- | --- |
| Full Go suite with disposable PostgreSQL/Redis and all integration fixtures | 635 tests/subtests passed; optional `TestSummaryPerformance` not enabled |
| Go vet | Passed |
| Frontend unit suite | 347 tests in 43 files passed |
| Backup/offsite/status/verifier/local-network/readiness Node suite | 55 passed; optional real-restic local repository test not enabled |
| Full coordinated backup and isolated restore | Passed; exact database fingerprints, referenced file bytes/inventory, corrupt manifest, busy lock and missing-file failure checks |
| Browser journey with newly built API and existing tested web image | Passed: registration, employee visit, reward and platform activity; no page errors; 17-table restore comparison passed |
| Monitoring | Rules/configuration, HTTP/content/redirect/TLS probes and Telegram mock FIRING/RESOLVED passed |
| Gitleaks, all local Git refs | 153 commits scanned; no findings under configured rules |
| npm dependency audit | 0 reported vulnerabilities |
| Recovery checker tests | 6 passed, also included in the Node suite |

The first full Go rerun exposed a test boundary mismatch after adding the database
eligibility gate; provider transport tests were kept, not skipped. A subsequent
rerun required fresh empty email/wallet fixture databases. Final results above
are from a successful full run using disposable fixtures. Only task-owned test
containers/networks/cache volumes were removed; no application volumes were pruned.

Browser evidence: `artifacts/tappix-launch-live-8800baaa-ff89-47c8-8ce1-08e2a2d6be9e/`
contains passed `manifest.json`, `workflow.json`, and `backup-restore.json`.
These artifacts are local/ignored. Final Go output is at
`/tmp/tappix-review-all-tests-final.jsonl`; temporary logs are not durable release
evidence. No remote CI run or release approval is implied.

## Still required before clients

- Deploy reviewed code and migrations 53/54 with rollback preparation. Running
  preview/QA instances do not demonstrate that these new fixes are deployed.
- Provision independent encrypted storage and recovery key access, activate the
  full-backup timer, and restore a real external snapshot without the original host.
- Check actual public ports, HTTPS, DDoS controls, storage permissions and billing
  policies after host/domain selection. Local loopback bindings are not an
  internet perimeter assessment.
- Test real independent downtime/recovery notifications and renewal reminders.
  Mock Telegram delivery is not production delivery. Replace any bot token or
  other credential previously shared in chat if it has not already been rotated.
- Approve real operator details and legal documents before opening registration.
- Decide measured recovery objectives and retention. Daily snapshots can lose
  post-snapshot changes; continuous WAL/PITR is not implemented. Recovery must also
  reconcile revocations/deletions, API keys and already-delivered external jobs.

Not covered here: a complete browser/page/device matrix, race-detector run,
independent paid penetration test, a fresh Go vulnerability database scan, every
public asset or deployment bundle, or actual external storage/provider behavior.
Automated scanners and passing tests reduce specific risks; they do not prove
absence of all secrets, leaks, logic bugs or compromise paths.
