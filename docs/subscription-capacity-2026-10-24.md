# Effective Subscription Capacity - 2026-10-24

## Scope

Business BQA-4: an owner needs actual usage, effective allowance and remaining capacity, not only standard catalog promises. This slice adds a read-only capacity section to the subscription page. It does not change company contracts, charge customers, enable paid delivery, or add a database migration.

## API and Rules

`GET /api/v1/subscription/capacity` is restricted to `company_owner`. The tenant comes from the authenticated session, never query parameters, headers or a guest card. Responses use `Cache-Control: no-store`; internal override reasons and authors are not exposed.

The response has `asOf`, `subscriptionStatus`, `readOnly` and five `items`. Each item includes `code`, `enabled`, `limit`, `used`, `remaining`, `state`, `source` and `overrideEndsAt`. Monthly notifications additionally include `period.from`, exclusive `period.to`, and the database timezone. The read uses a bounded repeatable-read, read-only transaction so counters and conditions form one snapshot.

| Resource | Usage definition |
| --- | --- |
| `customers` | Non-deleted customers of the company. |
| `staff` | Non-deleted employees, including blocked employees; not the owner. |
| `branches` | Non-deleted company branches. |
| `smart_links` | Company devices, including inactive devices. |
| `messages_monthly` | Notification records created since the database calendar-month boundary, including queued and failed records. |

Capacity and existing resource checks share entitlement resolution and count queries. The latest subscription is selected regardless of status, so an older active subscription cannot supply limits after the current one expires. Valid overrides take priority; expired overrides are ignored. Existing nullable override semantics are preserved: a null override limit inherits the catalog, it does not create unlimited access. Only a null effective limit is unlimited.

- `available`: remaining is `limit - used`.
- `exhausted`: remaining is zero, including when usage exceeds the limit; actual usage is not truncated.
- `disabled`: remaining is zero; existing usage remains visible.
- `unlimited`: limit and remaining are null, not fabricated numbers.

Subscription expiry still makes changes unavailable even when a numeric allowance remains. Missing subscriptions are read-only. The existing `past_due` grace semantics are preserved. Read failures return a generic error without partial capacity; existing resource checks now deny allocation when their usage query fails instead of treating it as zero.

## UI

The owner sees a separate capacity section between the current subscription and module access, with a timestamp, refresh control, independent loading/error/retry, temporary/permanent custom-condition markers and an expired-access warning. Catalog pricing is explicitly labeled as standard terms. Counts are never invented from a missing or malformed response. Component-local CSS does not add another global override layer.

## Important Limits of This Work

The notification allowance is a comparison with contract terms, **not a proven hard sending or spending cap**. The current notification send path does not call `checkLimit(messages_monthly)`; campaigns and external-provider costs are not fully represented by this counter. The UI states this distinction. Enforcing a global delivery budget requires a separate atomic reservation/reconciliation design across queues and providers.

This snapshot also does not make every existing allocation check atomic with its subsequent write. It is not a complete concurrency or security audit.

## Automated Verification

- Failing-first API regression reproduced the absent endpoint, then passed after implementation.
- Full isolated PostgreSQL/Redis API run with `-race`: 313 top-level tests, 1,313 successful test/subtest events, four tested packages; no failures. These are hierarchical counts, not 1,313 independent scenarios. The opt-in `TestSummaryPerformance` was not run.
- Targeted cases cover tenant/role isolation, default/custom/expired/null overrides, zero/unlimited/disabled/exhausted/over-limit values, missing/latest-expired subscriptions, effective expiry before background processing, and failed count queries.
- Frontend adds 48 tests covering rendering, response validation, expiry, keyboard refresh, retry, stale-data removal and cancellation.
- Full frontend suite: 496 tests in 47 files passed. The test environment still printed two existing unsupported-navigation notices, not failing assertions.
- Full ESLint, design-token, cascade, 11 architecture checks, proxy regression and API/web production Docker builds passed. TypeScript passed as part of the web build. `git diff --check` passed.

Raw local API evidence: `artifacts/admin-business-qa-20261024/capacity-full-api.jsonl` (ignored runtime artifact).

## Browser Verification and Local Update

Chrome verification used an isolated synthetic stack on loopback port 19198 with external application egress disabled. No real company subscription or tariff was edited.

- Standard capacity displayed 12 customers used out of 5,000, with 4,988 remaining.
- A temporary custom limit of 20 correctly showed 8 remaining and an expiry timestamp.
- Zero, over-limit, disabled and unlimited conditions retained actual usage and distinct labels.
- A simulated count-query failure removed stale counts and showed an independent retry; the current subscription stayed visible. Recovery restored counts.
- An expired subscription with remaining capacity showed read-only access.
- Desktop light/dark views and a measured 390 CSS-pixel mobile view were inspected. No horizontal page overflow or clipped capacity labels was observed. A legacy mobile `header p` rule initially hid the snapshot timestamp; a component-scoped display rule fixed it and the browser recheck confirmed visibility.
- No application error-console entries were captured in the final QA view. Tool selector evaluation timeouts after a reload were resolved by inspecting the current DOM; they were not application error reports.

The working local stack at `http://localhost:19088` was updated to the verified `capacity-qa-20261024` API/web images. A freshness guard rejected the first rollout attempt before any replacement; a new full database/uploads backup was then restored successfully and the rollout completed. Database, uploads and existing keys were preserved. Health, login and welcome checks passed. The previous `admin-business-qa-20261024` images/private compose file remain available for rollback; no migration was needed. The temporary QA containers/network were removed.

The source stand had zero uploaded files, so this recovery drill is not evidence of restoring real attachments. Backup is local-only, not independently stored or production-validated. No GitHub push or production deployment was performed.

## Real Owner Check: Still Required

Use a synthetic account, then observe one business owner without guiding their clicks:

1. Ask how many more customers they can add and where that number comes from.
2. Ask them to distinguish their custom allowance from the standard plan description.
3. Show an expired subscription with remaining capacity; ask whether new entries are allowed.
4. Show the notifications row; ask whether it proves delivery or guarantees a spending cap.
5. Simulate an unavailable count and ask what they would do next.

Record the first answer, hesitation and recovery path rather than asking whether the screen is liked. Suggested pilot acceptance criterion, not a market norm: the owner correctly answers all five without explanation; otherwise revise the specific labels and repeat. Agent and browser checks do not substitute for this observation.
