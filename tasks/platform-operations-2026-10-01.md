# Platform operations

## Scope and acceptance
- Attention queue uses actual program, valid visit and subscription state; window
  for an expiring subscription is seven days. Missing dates are not expired dates.
- One company workspace: owners/contacts, subscription, setup, guests, employees,
  visits, support, recent changes and campaign observations. No guest impersonation.
- Campaign funnel: intended recipients, accepted sends, unique recipients visiting
  within seven days of their accepted send. Not causal uplift or read receipts.
- Sensitive mutations require a bounded reason and transactional actor-aware audit.
- Real-browser launch flow uses only a separate test company, no external sends.

## Ownership and checkpoints
- [x] Faraday: backend attention/company overview, PostgreSQL tests.
- [x] Godel: sensitive mutations and audit, regression tests.
- [x] Parent: company workspace, reason inputs, API wiring, UI tests.
- [x] James: isolated actual-backend mobile launch scenario and evidence.
- [x] Integration: build, focused backend tests, frontend suite, desktop/mobile QA.

## Safety
Preserve existing staged/unstaged work and unfinished release plan. No production
data/schema updates, no outbound customer messages, no commit or push. Update only
QA after verification and retain old image tags. Never report fixture tests as
real provider delivery or physical NFC scanning.

## Implemented contracts
- Super-admin GET `/admin/attention`: `q`, `reason`, `limit`, `offset`; only
  non-deleted companies. A bounded server-side search covers the entire result set.
- Super-admin GET `/admin/companies/{id}/overview`: owners, subscription, setup,
  current counts, latest 10 visits/support requests/campaigns and 20 audit events.
  Guest/staff/visit tabs reuse paginated `/admin/directory`.
- Dates use Asia/Almaty. Campaign visit windows are 168 hours from each accepted
  treatment send; reversed visits excluded. Audience includes holdout recipients.
  Email observations are hidden if the current transport is test or unknown;
  historic provider configuration is not stored and delivery/read receipts are
  not inferred from SMTP acceptance.
- Status, subscription, plan, manual bonus and approval changes require 5-500
  trimmed Unicode characters. `reason` is used for admin/approval actions;
  the existing bonus `description` field remains the reason. Authenticated actor
  and before/after state are committed atomically with the action. Generic HTTP
  attempt logs remain separate from these domain events. APIs return only the
  reason/actor/action fields in the audit list, not arbitrary secret-bearing JSON.

## Verification and limitations
- Frontend: 275 tests across 33 files passed. TypeScript/production web build passed.
  API Docker build passed. Lint has zero errors and five existing navigation warnings.
- Agent backend run: `go test ./... -count=1` passed against disposable PostgreSQL;
  Redis-dependent tests skipped. Focused admin/company/campaign fixtures passed.
- Browser fixtures: five projects passed (desktop and 320/375/390/430 px), including
  axe checks for overview/company screens and reason-dialog cancellation. Screenshots:
  `/private/tmp/tappix-operations-verified`. Anonymous attention request returns 401.
  Fixed a transient navigation color contrast regression instead of disabling axe.
- Actual-backend launch test rerun on integrated operations API/web images:
  `artifacts/tappix-launch-live-6d7aa25e-bca2-4601-b35d-2801cbf62ff9`.
  Mobile registration, saved session/card, employee visit, earned reward redemption,
  and platform totals passed: 1 guest, 1 visit, 1 redeemed reward, 20 points.
  Temporary database/network cleanup completed without failures.
- This is browser mobile emulation, not physical NFC/camera testing. No external
  email/Telegram sends, full-repository E2E suite or production load test was run.
- QA only: <http://localhost:19088/admin>, web/API tags `operations-20261001`.
  Previous `platform-20261001` tags retained. Rollback those two image tags together
  and recreate only web/API with `up -d --no-deps`; no schema rollback is needed.
  Production 8088 and its database were not modified. No commit/push.
