# Owner history and reward-rule pages — 2026-11-05

## Owner customer history

The old history endpoint silently stopped at 100 visits and 100 ledger entries.
The UI could not request older records, and its average visit interval depended
on the downloaded subset. The new response retains both arrays, adds independent
`data.pagination` entries, and includes an initial full-history summary. Default
page size is 25, maximum 100. Continuation specifies one section and a stable
`(created_at,id)` cursor. Summary values do not change as pages are appended.

History loading/errors no longer hide a successfully loaded customer profile.
Retries preserve rows; full refresh invalidates old cursors and replaces the
summary. Customer changes and refreshes cancel old requests. Legacy references to
another company's branch/employee cannot disclose their names. Deleted or foreign
customers return empty histories. No balances or existing data are rewritten.

RED reproduced 100 rows where the first-page bound should be 25. Disposable
PostgreSQL/Redis tests subsequently retrieved all 105 visits and 105 ledger rows,
including timestamp ties, and checked limits, tenant scope, archived customers and
legacy relation isolation. Eleven focused frontend tests passed, including failed
refresh retry, independent pages, same-day averages and stale customer responses.

## Reward rules

The list now preserves ascending `(priority,created_at,id)` order with a distinct
priority/time/UUID cursor. Default size is 25, maximum 100; data remains an array
with optional `meta.pagination`. `definitionId` filters each page within the
tenant. Foreign, missing and archived definitions share a 404 response. Archived
definitions are excluded from global pages too; a regression test first reproduced
their exposure in the global list.

The reward UI loads global and selected-definition rules independently on request,
with cancellation, error/retry and explicit subset counts. Conditions not yet
loaded are not mistaken for a manual-only reward. Internal reward evaluation and
financial operations are unchanged. API details are in `docs/openapi.yaml`.

Validation: two rule API tests with 14 named subtests passed on disposable
PostgreSQL; 14 focused rule UI tests and the combined 552-test frontend suite
passed. Independent code review found no remaining blocker after corrections.

## SQL measurement

An ignored local fixture inserted 20,000 rules for one company inside a transaction
and executed the handler's actual SELECT with `EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON)`
five times unfiltered and five times filtered by definition. The transaction was
rolled back; no QA or client data was used.

| Query | Rows returned | SQL execution range |
|---|---:|---:|
| Global first page | 26 (including continuation probe) | 4.091–4.242 ms |
| Selected-definition first page | 26 | 3.905–3.981 ms |

The existing indexes do not fully cover the ordering, but this local fixture does
not establish a need for another index. No index migration was added. These are
single-machine SQL measurements, not end-to-end latency, production p95, concurrent
load or an assurance about arbitrarily large tenants. Raw plans remain ignored at
`artifacts/performance/rule-pages-20000.json`.
