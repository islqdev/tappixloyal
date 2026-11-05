# History, rule pages, Poster recovery and customer quotas — 2026-11-05

Functional source: `280d4a5d97ab642b452d054da0c4b169d35e2f01`, branch
`fix/customer-history-pagination`. This continues the earlier
[delivery/pagination work](performance-delivery-pagination-2026-11-05.md).
Documentation-only commits after this revision do not change the binaries.

## Changes

- Owner visit and bonus histories have independent cursor pages and retries.
  Visit totals, latest visit and mean interval come from the entire history,
  not the current page. Loading or failure is distinct from confirmed emptiness.
- Reward rules have bounded pages and a tenant-scoped definition filter. Archived
  definitions are excluded. The UI distinguishes loaded subsets and pending rules.
  See [API, UI and SQL measurements](remaining-pagination-2026-11-05.md).
- Poster jobs have bounded attempts, renewable ownership, recovery, transactional
  fencing and resource budgets. Cross-connection refunds are rejected. See the
  [migration and limitations](runbooks/poster-job-recovery.md).
- Customer creation uses one company-scoped transaction lock across the owner API,
  guest registration and Poster import. Quota checks and inserts now commit
  atomically. Existing Poster matches consume no additional capacity. Overrides,
  subscription expiry and unlimited plans retain their existing interpretation.
  No customer, balance or historical ledger was removed or rewritten.
- Guest welcome points are read through the held transaction, without acquiring
  another pool connection. Invalid, negative or overflowing int32 values retain
  the old zero-point fallback; consent recording remains intact.

## Focused regression evidence

All fixtures are disposable and use synthetic data and mock external transports.
No paid API, real Poster account or real customer delivery was used.

- History: all 105 visits and 105 ledger entries can be retrieved, including tied
  timestamps; tenant/deleted-record and inconsistent relation checks passed.
- Rules: two API tests with 14 subtests; 14 focused UI tests passed. The local
  20,000-rule SQL experiment did not justify another index migration.
- Poster: HTTP API race suite 30.986 s and adapter suite 1.586 s; ownership loss,
  exhausted recovery, subscription changes, single-connection pools, input bounds,
  cross-connection refunds and migration down/up passed.
- Quotas: RED reproduced excess creation in all six pairs of API/guest/Poster
  concurrent requests. Final focused race suite passed in 12.521 s, including
  policy overrides and existing matches at capacity. A separate RED reproduced
  welcome overflow returning 500; GREEN preserves 201, zero points and consent.
- Independent code review identified and resolved archived rule exposure, stale
  history cursors, cross-connection refunds, terminal inbound status and welcome
  overflow. No remaining blocker was identified within those reviewed changes.

The first all-fixture Go run exposed a test setup issue: renaming a fixture table
allowed PostgreSQL to resolve a same-named table through the `public` search-path
fallback. The expected database error therefore did not occur. A focused RED
reproduced it. The test now renames the required column while keeping the fixture
relation present; all HTTP 500/no-partial-data/fail-closed assertions are retained.
The focused capacity race suite passed in 3.345 s. Application code is unchanged
by this test correction (`e21b6c5`).

## Local release and QA evidence

| Check | Result |
|---|---|
| Complete Go suite with PostgreSQL/Redis and `-race` | Passed after the fixture correction; HTTP API 190.097 s, integration 2.655 s, server/runtime-role checks passed |
| Go formatting and vet | Passed |
| Frontend unit/component suite | 552 passed across 51 files |
| Frontend lint, TypeScript, production build | Passed |
| Design tokens, cascade and architecture | Passed; 61 global style files, no duplicate rules |
| Strict Linux visual suite | 28 passed, unchanged baselines mounted read-only |
| Rebuilt API/web isolated browser release audit | 15 passed; four roles, six visits, reward, next cycle, analytics, public/mobile pages and CSP |
| Updated QA desktop/mobile search and session checks | Four passed |
| Deployment/security script checks | 213 passed, three optional checks skipped |
| Recovery/network/offsite guard suite | 76 passed, one optional real-restic case skipped |
| Full database/upload backup test | Passed with migration 60 and exact synthetic PNG restoration |
| Dependency audit, runtime packages | `npm audit --omit=dev`: zero known findings; deferred development-chain advisory remains recorded in the 31-item checklist |
| Go vulnerability reachability | Native Go 1.27.3 and Docker Go 1.26.10 scans passed: no affected imported packages/called symbols; one unused-package module advisory noted below |
| Offline secret scan | This branch's seven commits after `ee075e4` scanned with redacted output; no scanner findings |

Release evidence is ignored locally at
`artifacts/tappix-launch-live-39a18c94-0bc3-409c-9f65-6813e6dd4354/`.
Its manifest reports all 60 migrations and no cleanup failures. Both Docker
images were rebuilt locally; no GitHub runner was used.

QA at `http://127.0.0.1:19088` now reports source `280d4a5` and schema `000060`;
PostgreSQL, Redis and workers are healthy. Counts remain 3 companies, 135 customers
and 6 users. Before updating, the old API/workers were stopped and migration 60
was applied transactionally. The verified pre-update backup remains privately
ignored at `backups/qa-quota-20261105/tappix-backups/`; previous image references
are retained for controlled rollback. QA has no active uploaded attachments;
the separate synthetic PNG restore test exercises actual file bytes.
After the update, a new full QA bundle was restored successfully with schema 60
(`backups/qa-history-rules-20261105/tappix-backups/`, privately ignored). Both QA
restore exercises are local; neither is an external recovery proof.

The complete Go run enabled `TEST_DATABASE_URL`, `AUTH_TEST_DATABASE_URL`,
`TENANT_GUEST_TEST_DATABASE_URL`, `LOYALTY_TEST_DATABASE_URL`, isolated email/wallet
databases, `HARDENING_TEST_DATABASE_URL` and both Redis fixture addresses. It did
not rely on the default run that skips database-dependent cases. PostgreSQL/Redis
fixtures were separate from QA and the application databases.

Both native `govulncheck` (Go 1.27.3) and the Docker Go 1.26.10 scan reported no
vulnerable imported packages or called symbols. The module inventory includes
`GO-2026-5932` in the unused
`golang.org/x/crypto/openpgp` package; Tappix imports other packages from that
module. No dependency was force-upgraded. Recheck that advisory before the pilot
or before introducing any OpenPGP usage. Reachability scanning is limited to known
advisories and the code paths the tool can identify.

## Boundaries

These local checks are not a guarantee of no vulnerabilities, production capacity
or uninterrupted service. A VPS, domain and independent backup storage have not
been purchased. External encrypted restore, production HTTPS/firewall/DDoS setup,
field monitoring and real SMTP/Poster behaviour remain unverified. A local backup
does not protect against losing this Mac. Poster transaction batches exceeding
1,000 records fail explicitly and need a bounded historical import workflow.

The [31-item checklist](performance-checklist-31-2026-11-05.md) separates implemented,
measured, deferred and infrastructure-dependent work. Existing GitHub CI gates
remain intact; canceled or unrun Actions are not described as passing.
