# Admin and Business QA Follow-Up - 2026-10-24

## Scope and Method

Two QA agents reviewed the platform administrator and business-owner workflows. Four implementation agents handled bounded frontend/backend tasks; the main agent coordinated API contracts, reviewed changes, added provisioning/expiry regressions, ran the final suites and verified the assembled images in Chrome.

These are agent reviews and synthetic walkthroughs, not interviews with real owners or proof of demand, accessibility compliance or complete security. Original findings describe the pre-fix build:

- [Admin review](admin-qa-2026-10-24.md)
- [Business-owner review](business-qa-2026-10-24.md)

Browser mutations were confined to a disposable, synthetic QA stack on loopback port 19198. PostgreSQL and Redis had no host ports; its internal application network had no external delivery access. No paid models, customer emails, purchases or real subscription payments were triggered.

## Implemented

| Area | Change | Evidence |
| --- | --- | --- |
| Admin 1, 3, 5 | New active assignments have a finite month/year; default trial stays seven days. Activation/renewal is explicit and separate from company unblocking. Management shows company status, subscription status and end date. Active provisioning ignores stale trial days. | Backend/frontend tests; browser renewed an expired synthetic Start subscription to 24 November 2026. |
| Admin 2 | Monthly recurring contract value normalizes supported billing periods, separates currencies and excludes expired/ineligible subscriptions. It is explicitly not received cash. Provisioning uses the plan currency, not the company's display currency. | Currency/annual/expiry tests; browser showed calculated monthly value and unavailable payment evidence. |
| Admin 4 | Untouched provisioning limits inherit the selected catalog. Intentional custom limits are optional; explicit zero messages disables that allowance. Invalid zero/negative operational limits fail before writes. | Unit and PostgreSQL integration regressions. Existing overrides are not silently deleted. |
| Business 1 | Setup is mode-aware for stamps/points/discount; collected KPIs no longer disappear behind an unfinished setup checklist. | Mode/readiness and frontend tests. Browser fixture used stamps; fresh points/discount coverage was automated. |
| Business 2 | Overview and analytics use company calendar dates and valid, non-reversed tenant visits. Returning guests have a valid visit before the selected period. First/repeat visit series retain their distinct lifetime-ordinal meaning. Overview shows dates/timezone and lifetime metric labels. Retention change is labeled percent, not percentage points. | Timezone/branch/reversal/tie tests and real browser cross-page comparison. |
| Business 3 | Current-plan activation/renewal contact is available for trial/active/expired/cancelled/payment-due states, with truthful date labels and the chosen billing interval. Trial is not displayed as a paid charge. | Lifecycle unit tests; browser inspected trial activation mailto without sending it. |
| Business 5 | Overview-to-analytics links preserve period and branch, including calendar month versus rolling 30 days. | Mapping tests; browser verified seven days plus a selected branch. |
| Admin detail expiry | Detail/readiness reports an expired subscription before a background worker updates its stored status. Read requests do not mutate that status. | Failing-first regression, then full API race suite. |

Subscription assignment replaces the current period starting at confirmation; the confirmation explicitly states this. It is not payment reconciliation or an automatic extension from the old paid end date. Historical null-ended subscriptions and manually agreed overrides were preserved, not retroactively rewritten.

## Verification

- Frontend: **448 tests passed in 46 files**. Full ESLint passed.
- API: **309 top-level tests passed**, **1,296 passed test/subtest events**, with `-race`. These are hierarchical counts, not 1,296 independent scenarios. Four tested packages passed; packages without tests were reported separately. `TestSummaryPerformance` remained opt-in and was not run.
- Architecture: 11 checks passed; no duplicate global declarations found. Design-token and cascade gates passed with their existing debt baseline unchanged.
- Proxy regression passed, including same-origin camera permission and nonduplicated nonce CSP.
- API and web Docker builds passed; web production build and TypeScript checks completed.
- `git diff --check` passed. Private stand configuration, credentials and backup result files are ignored by Git. This check is not a fresh full-history secret audit.
- Isolated role check: anonymous admin/analytics requests returned 401; owner requests to admin dashboard/company endpoints returned 403; owner analytics returned 200.

Final Chrome checks on rebuilt QA images:

- Expired company subscription remained distinguishable from active company status; explicit same-plan renewal produced a finite end and removed the expiry attention flag.
- Overview Today and Analytics Today both showed zero visits/returning guests for 24 October in Asia/Almaty.
- Overview seven days / "У парка" and the linked Analytics selection both showed three visits and three returning guests.
- Trial subscription showed "Пробный доступ", its actual fixture end date, and an activation contact action. The seeded 90-day trial is fixture data, not the new default.
- Subscription at measured 390 CSS pixels and admin company-management dialog at measured 390 CSS pixels had no observed horizontal page overflow or clipped action text. Desktop screens were also inspected. This is bounded responsive coverage, not every device/route.
- No captured application error-console entries in the final two QA tabs. One stale CSRF context was rejected without a write; explicit retry after the supplied session refresh succeeded.

Raw local API evidence: `artifacts/admin-business-qa-20261024/full-api-race.jsonl`. Browser evidence is recorded in the tool-session observations; no screenshot files are claimed.

## Local Rollout and Recovery

A fresh coordinated database/uploads backup was restored successfully before updating the working local stack on `http://localhost:19088`. There were zero uploaded files on this source stand, so this does not establish restoration coverage for real attachments or external storage.

Only API/web containers were replaced with the exact verified images tagged `admin-business-qa-20261024`. Database, uploads, session/integration keys and existing subscription records were preserved. No new schema migration was introduced by this QA slice. Health, login and welcome checks passed after replacement; the previous `wallet-qa-20261024` images and private compose configuration remain available for rollback. This was a local rollout, not a production deployment or GitHub push.

## Open Work

1. **Business BQA-4 display follow-up completed:** effective usage, limits and remaining capacity now have a dedicated owner view. See [capacity implementation and verification](subscription-capacity-2026-10-24.md). Global notification sending/spending enforcement remains a separate gap; the display does not establish a hard budget cap.
2. Historical indefinite subscriptions and custom overrides need an operator-reviewed data audit. No automatic shortening of access, deletion or charging was performed.
3. Actual payment receipts/reconciliation are not implemented by these changes; activation is an admin access decision, not evidence of money received. The contact path still relies on the configured support mailbox being operated.
4. Real first-time owner/operator observation is still needed to validate comprehension. Campaign availability/setup wording, catalog module terminology and dense mobile pages remain usability follow-ups, not proven resolved by the focused fixes.
5. External encrypted backups, independent recovery and production readiness remain separate, unconfirmed requirements. This report does not claim there are no vulnerabilities.
