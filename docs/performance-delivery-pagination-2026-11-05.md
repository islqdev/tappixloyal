# Delivery recovery, pagination and local verification — 2026-11-05

Runtime source: `de3618ea1f3a88a1a6f4cc99c7b03c5ddde8cf71` on local branch
`fix/delivery-recovery-pagination`. Later documentation-only commits do not change
the running binaries. Production hosting, domain and offsite storage are absent.

## Completed changes

- Webhook recovery uses bounded claims, leases and fenced completion. Attempts
  survive process death; blocked/deleted companies cannot dispatch queued payloads.
- Reports renew ownership, retain recipient acknowledgments and snapshots, and
  have a total deadline. A dedicated ownership connection avoids starving the
  work pool, including `MaxConns=1`. One extra DB connection per report worker must
  be included in capacity planning. See the [rollout runbook](runbooks/background-delivery-recovery.md).
- Reward definitions, customer rewards, event timeline and guest ledger use
  bounded cursor pages with manual continuation/retry. Data arrays are retained;
  `meta.pagination` is additive. Active guest rewards have independent continuation
  so archive pages do not hide them. Requests are canceled/invalidated across
  customer changes, catalog reloads and wallet refreshes.
- Customer base CSS loads with the screen; [measurements](performance-customers-css-2026-11-05.md)
  include the bytes added by scoping as well as the global reduction.

## Local evidence

| Check | Result |
|---|---|
| Frontend unit/component suite | 538 passed, 51 files |
| Go packages with race detector | Passed; DB-specific cases additionally ran on disposable PostgreSQL/Redis |
| Focused delivery regressions | Concurrent claims, two actual webhook process kills, fenced completion, tenant checks, bounded attempts, report acknowledgment retry, SMTP cancellation and pool saturation passed |
| Cursor API/SQL | Multiple pages with tied timestamps, tenant/customer isolation, limit/offset compatibility and active reward continuation passed |
| Lint, TypeScript/production builds, style/token/cascade checks | Passed |
| Strict Linux visual suite | 28 passed, zero differing pixels; existing baselines mounted read-only |
| Isolated browser release audit | 15 passed, including guest/staff/owner/MFA administrator, six visits, reward, next cycle, analytics, public/mobile pages and CSP |
| Updated QA browser smoke | Four desktop/mobile search/session checks passed |
| Full DB/upload backup test | Passed on temporary resources; exact PNG bytes restored, missing/corrupt inventory and dirty migration rejected |
| Network/recovery/offsite guard tests | 76 passed; one optional real-restic local-repository case skipped (binary not configured) |
| Offline Gitleaks scan | Seven commits after `origin/main` scanned with redacted output; no findings. This is a focused scanner result, not proof that every possible secret is absent. |

Visual execution reused a local Linux image only after verifying identical
package-lock/workspace manifest and dependency configuration. New source was
rebuilt; thresholds and baselines were unchanged. No cloud runner was used.

Release evidence is ignored locally under
`artifacts/tappix-launch-live-584ab39f-4179-49b0-8c4a-2564b81fe907/`; its manifest
reports schema 59, successful proxy-spoof protection and no cleanup failures.
That disposable database was restored separately and compared to its source.

## Updated QA and recovery limits

`http://127.0.0.1:19088` runs the new images after stopping old workers and applying
migrations 58/59 transactionally. Health reports schema `000059`, PostgreSQL,
Redis and workers OK. Counts remain 3 companies, 135 customers and 6 users.
Before migration, a coordinated local archive was verified in a disposable
restore: `backups/qa-delivery-20261105/tappix-backups/` (ignored, private permissions).
QA has no active uploads; the separate full-backup test verifies synthetic PNG
bytes. Neither test proves external storage or recovery after losing this Mac.

SMTP acceptance followed by a crash before acknowledgment can still duplicate
mail; webhook receivers must deduplicate stable IDs. Legacy CustomerAdminHistory
visits/bonuses remain capped at 100 and reward rules remain unpaginated. Remaining
performance work is recorded in the [31-item checklist](performance-checklist-31-2026-11-05.md).

## GitHub Actions budget

PR #49 merged into `main` after all 11 checks passed, before the budget instruction.
PR #50 (customer CSS) and #51 (webhook recovery) were already pushed when Armat
required approval for further Actions spending. Their active runs were canceled;
canceled checks are not passing checks and those PRs were not merged.
Subsequent commits, builds and tests stayed local. `AGENTS.md` requires explicit
approval before a push, merge or manual run that would start Actions; existing
quality gates remain enabled.
