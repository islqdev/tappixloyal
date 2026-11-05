# Poster import recovery and limits

Migrate through 60 and drain old integration workers before starting this version.
The additive migration provides ownership fields, a recovery index and an ordinary
invoker-rights transaction guard. It adds no global triggers or elevated roles.
Retain the database/upload backup and matching images before rollout.

Claims require an active, non-deleted company, a writable subscription, and an
active/degraded connection belonging to that company. Attempts are durably counted
at claim time and bounded by `max_attempts`. Expired abandoned claims recover;
exhausted claims become terminal. Recovery also updates the matching inbound
webhook delivery and reconciliation status, rather than stranding their statuses.

An attempt has a two-minute total deadline, a renewable 30-second lease, and
five-second renewals. Ownership uses one extra PostgreSQL connection outside the
ordinary work pool, explicitly closed at completion. Budget it alongside report
ownership connections. Writes recheck ownership, company and connection state
inside their transactions. Stale workers and a company blocked during a fetch
cannot continue changing imported data.

Canonical sales/refunds retain their existing ledger, subscription and idempotency
logic. A typed `NewServiceWithGuard` callback performs the ownership check inside
those transactions; the existing `NewService` constructor is unchanged. Refunds
also lock and verify the actual sale's connection, so another connection cannot
refund it using a coincident external ID.

## Resource budgets

- HTTP requests have a 20-second budget; response bytes remain capped at 16 MiB.
- Customer pages are capped at 100 records before canonical allocation.
- Location/transaction batches are capped at 1,000 records; a single transaction
  lookup accepts one record. Oversized arrays fail rather than truncate silently.
- A customer job writes at most 5,000 records. One additional empty-page probe
  distinguishes exactly 5,000 from an oversized import; the total deadline remains.
- Retained per-record failure details are capped at 100, with bounded strings.

These are conservative implementation budgets, not provider limits or a billing
guarantee. In particular, a transaction query returning over 1,000 records fails;
large historical imports need a separately designed bounded date/batch workflow.
Do not enable production Poster import without checking the real account's volume
and requirements. The integration remains disabled by default.

## Local verification

Disposable PostgreSQL/Redis and mock transports covered active/inactive companies,
paused/foreign connections, subscription expiry before/during fetch, recovery,
fencing, total timeout, concurrent claims, renewed ownership, session loss, a
single-connection pool, exact customer budget, cross-connection refund rejection,
inbound terminal state, and migration rollback/reapply. The focused race suites
passed (httpapi 30.986 s; adapter 1.586 s). No real Poster account or external
delivery service was used. Successful local tests do not establish production
infrastructure readiness or exactly-once external side effects.
