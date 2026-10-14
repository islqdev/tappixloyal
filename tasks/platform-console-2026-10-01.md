# Platform console

## Scope
- Improve the platform owner's console, not the tenant dashboard.
- Retain provisioning, subscriptions, support sessions and audit.
- Read-only activity overview for all non-deleted companies or one company:
  today, last 7 days, last 30 days; valid visits, distinct guest cards,
  new registrations, redeemed rewards, daily series, per-company totals.
- All platform reporting uses the explicitly displayed Asia/Almaty timezone.
  A guest with cards in two companies counts twice across the platform.
- Paginated server-side guest/staff search and visit history, company scoped.
- No fabricated service health, no zeros on failed requests; retry and loading states.
- Sensitive mutations require confirmation; no password resets or guest impersonation.

## Boundaries
- New GET endpoints remain protected by platform authentication and super_admin role.
- Queries are parameterized, bounded, no-store; never return secrets or login QR payloads.
- Exclude reversed visits and deleted companies. Deleted guest records are omitted from
  directories, but historical valid visits remain in aggregates, with anonymized labels.
- No schema migration, live data edits, automatic sends, commit or push.

## Verification
- PostgreSQL fixtures: period boundaries, company isolation, reversed visits, deleted
  records, duplicate joins, series/KPI equality, pagination and empty/error results.
- Unit/UI: filters, retry, stale response handling, navigation.
- Browser: desktop/mobile, no overflow, readable tables, screenshots.

## Implemented contract
- `GET /api/v1/admin/activity`: `companyId` and `period` (`today`, `7d`, `30d`).
  Returns one database snapshot with metrics, company breakdown and daily series.
- `GET /api/v1/admin/directory`: `kind` (`guests`, `staff`, `visits`), optional
  `companyId`, `customerId`, `q`, `period`, `limit` (1-100) and `offset`.
  Guest and staff directories are current records, not period-filtered cohorts;
  the period applies to the visit journal. Guest visit totals are lifetime totals.
- Returning guests are distinct cards visiting in the selected period with a valid
  visit before its start. Staff counts represent company access memberships,
  including invited/blocked access, not unique people across the platform.
- The interface retains existing company management and requires confirmation
  for status/plan changes. This is not unrestricted guest editing or impersonation.

## Verification results
- Frontend: 268 unit tests passed across 30 files; production build/TypeScript passed.
- Backend: `go test ./...` passed; database-dependent tests in that run may skip.
  Five focused admin tests also passed against a separate migrated PostgreSQL fixture.
- New browser scenario passed on desktop and 320/375/390/430 px widths, including
  axe accessibility checks, filters, pagination, guest history, cancellation of
  blocking and network error/retry. Browser API responses are fixtures; PostgreSQL
  handlers were exercised separately, not through a real authenticated browser session.
- Anonymous requests to both new endpoints on QA return HTTP 401.
- Lint: no errors, five existing warnings. Token/cascade and whitespace checks passed.
- No full-repository browser suite, real messaging deliveries or production load
  benchmark was run for this change. Existing secondary operational panels outside
  the new activity workspace were not comprehensively audited.

## QA deployment and rollback
- Updated only `tappixpr20260928` web/API: <http://localhost:19088/admin>.
  Requires the existing platform administrator account. Production port 8088 unchanged.
- Images: `tappixpr20260928-web:platform-20261001` and
  `tappixpr20260928-api:platform-20261001`.
- Prior QA images retained for rollback: web `marketing-20261001`, API
  `campaign-visits-20261001`. Set these two image tags in the QA Compose overrides
  and recreate only web/API with `up -d --no-deps`; do not run `down -v`.
- No schema changes, production migration, commit or push performed for this task.
