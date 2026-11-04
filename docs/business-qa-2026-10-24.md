# Business Owner QA - 2026-10-24

Follow-up: [implemented fixes, final verification and remaining work](admin-business-qa-release-2026-10-24.md). BQA-4 remains open; findings below preserve the original pre-fix review.

## Verdict and Evidence Boundary

The owner can find the scanner, customers, period/branch controls and subscription page. Analytics explains its metrics and distinguishes an empty period from a failed request. However, the first-use gate, inconsistent metric contracts and renewal path need correction before using this account as a convincing subscription sales experience. This is an expert walkthrough, not evidence from interviews or real customer behaviour.

Scope: five prioritized work items below. No application edits, commits, child agents, paid models or external sends. Existing dirty files were read without reverting changes. The only file written by this reviewer is this report.

Skills read: `code-review-and-quality` and `browser-testing-with-devtools`. User constraints take precedence: no mutation testing of source files; browser control exclusively through `cua_repl`, in a reviewer-created Chrome tab. No viewport override was made.

Browser: `http://127.0.0.1:19198`, synthetic owner of "Кофейня «Тёплый двор» (демо)". Observations approximately 04:31-04:35 Asia/Almaty on 24 October 2026. Credentials were used only for the supplied local login and are omitted here. No request was intentionally made to port 19088. All reviewed application routes were opened through the browser UI; no direct API or database queries were used against the stand.

Main supplied fixture ground truth: 12 guests, 48 visits and 48 sales all-time; 44 visits in the moving last 30 days, 22 per branch; Growth trial at 14,990 KZT ending in 90 days, with no confirmed subscription payment. These are supplied fixture facts, not independently queried database results. Calendar windows differ from a moving interval and must be compared explicitly.

Source references describe the working tree read during review, before any concurrent implementation fixes. Browser observations describe the currently supplied images; they are not proof that every dirty source change is deployed.

## Top Five

### BQA-1 - P1: Valid Points/Discount Programs Can Keep the Owner Stuck in Setup

**Evidence: confirmed by source; not reproduced in the browser because this fixture already has a stamps rule.**

- `apps/api/internal/httpapi/dashboard_v2.go:141` calls a program configured only when `company_settings.loyalty_reward_rule_id` is non-null. It also requires an active reward definition.
- `apps/api/internal/httpapi/dashboard_v2.go:146` makes these conditions mandatory for `launched`.
- `apps/api/internal/httpapi/portals.go:284` creates that rule/definition only for `stamps`; a new points or discount program does not acquire the required stamp rule.
- `apps/business/components/overview-page.tsx:456` shows setup when not launched, and `:491` renders all four KPIs and business details only when launched.

**Repro fixture:** a fresh tenant whose first published mode is points or discount, a working registration device and at least one valid visit, but no historical stamps rule. Open `/`. Expected: existing statistics and mode-appropriate readiness. Source-derived actual: setup checklist remains, statistics are hidden. Converting an existing stamps tenant is not a valid reproduction because its old rule ID remains stored.

**Owner impact:** a valid paid customer's program can appear unfinished, and its existing activity is inaccessible from the overview. This is a deterministic gate defect, not a preference about layout.

**Bounded backend task:** calculate readiness for the selected mode, using active program settings/rules; do not require a stamp reward for points/discount. Use the already mode-aware logic in `apps/api/internal/httpapi/admin_company_overview.go:38` as a reference, without expanding this into an architecture refactor.

**Bounded frontend task:** allow statistics to render independently of the setup checklist and make checklist requirements mode-appropriate. Keep inactive/incomplete readiness visible without erasing historical data.

**Acceptance:** fresh stamps, points and discount fixtures with a visit display KPIs; incomplete setup has a truthful next action; previously collected data remains visible if a reward is disabled.

### BQA-2 - P1: Owner Statistics Use Conflicting Definitions, Calendars and Delta Units

**Evidence: cross-page mismatch and wrong delta unit reproduced in browser; query differences confirmed in source.**

Browser observations, all branches:

| Screen and selected period | Visits | Returning guests | Visible calendar context |
| --- | ---: | ---: | --- |
| Overview, 30 days | 44 | 3 | Only "30 дней" in the main KPI area |
| Analytics, 30 days | 43 | 10 | 25 September-24 October, Asia/Almaty |
| Overview, Today | 1 | 1 | Expanded chart: "пик 1 - 23 окт." |
| Analytics, Today | 0 | 0 | 24 October-24 October, Asia/Almaty |

Do not describe the 44/43 difference as a lost visit: the Today reproduction demonstrates different calendar days, and the supplied 44 is a moving-window count.

**Concrete causes:**

- `apps/api/internal/httpapi/dashboard_v2.go:34` uses server-local `time.Now()`; `:15` constructs local midnight and `:97` uses the database session's date cast. Analytics loads the company timezone at `apps/api/internal/httpapi/analytics_summary.go:120` and resolves the period with it at `:147`.
- `apps/api/internal/httpapi/dashboard_v2.go:58` requires a returning guest to have a visit before the selected period. `apps/api/internal/httpapi/analytics_summary_query.go:32` counts any selected visit with historical ordinal greater than one, including a second visit inside that period. Both screens label the result "Вернувшиеся гости" (`overview-page.tsx:79`, `analytics-page.tsx:145`).
- `apps/api/internal/httpapi/analytics_summary_query.go:20` does not exclude reversed visits before ranking/counting. Overview does exclude them at `dashboard_v2.go:56`. Reversal inflation is source-confirmed; no visit was reversed in this browser session.
- On `/loyalty`, the fixture displays retention **90.9%** with **+173 percentage points**. `apps/api/internal/httpapi/loyalty_performance.go:164` returns relative percentage change through `percentChange` (`:52`); `apps/business/components/loyalty-metrics.tsx:233` labels it as `п.п.`. The unit is demonstrably incorrect. For a previous 33.3% and current 90.9%, the difference is 57.6 percentage points, while relative growth is approximately 173%.

**Repro:** compare Overview and Analytics with Today/all branches during the UTC/Asia-Almaty date boundary; then compare the returning guest metric with a new guest whose first two valid visits are both within one selected period. Separately open `/loyalty` on the provided fixture and read the retention delta.

**Bounded backend task:** align only the dashboard/summary visit selection contract: company timezone, valid visits before ranking, and a single documented meaning for returning guests. Keep first/repeat series and totals consistent. Do not rewrite unrelated historical sales reports.

**Bounded frontend task:** show the actual overview dates/timezone and match its metric definitions to Analytics. Correct the retention delta unit using the existing percentage value, or compute percentage-point difference from current and previous; do not label a relative change as points.

**Acceptance:** same company/period/branch yields matching visit and returning counts; reversed first visits cannot make a later valid first visit appear repeat; midnight boundary fixtures agree; the seeded retention display no longer claims +173 percentage points.

### BQA-3 - P1: Expired Current Plan Has No Renewal Action

**Evidence: source-confirmed for expired/cancelled states; trial page and existing contact links inspected in browser. Expiry itself was not reproduced.**

- `apps/business/components/subscription-page.tsx:100` identifies the current card solely by `value.tier === plan.id`.
- `:126` always renders disabled "Подключён" for that card. Only other plans have a contact link, whose subject requests a plan change.
- `:66` always says "Следующее продление" even for a past expiry; `:72` labels any missing end date "Пробный период" regardless of status.
- `apps/api/internal/httpapi/entitlements.go:63` blocks mutations when the subscription has expired or been cancelled. The inability to renew is therefore relevant to the owner's daily work, not just presentation.

**Repro fixture:** keep the tier, change the synthetic subscription to expired with an end date in the past, then open `/subscription`. Expected: expired status, ended-on date and a contact action to renew this same plan. Source-derived actual: correct status text can coexist with disabled "Подключён" and a past "next renewal" date.

**Observed trial state:** the browser shows Pro, 14,990 KZT/month, "Пробный период", end date 22 January 2027 and 90 days remaining. This is not evidence of a completed payment. Switching the catalogue to annual updates Pro to 149,900 KZT/year while the current subscription correctly stays 14,990 KZT/month. No mailto link was activated and no payment was attempted.

**Bounded frontend task:** offer the existing contact mechanism for activating/renewing the current plan; choose date/action wording by trial/active/past_due/expired/cancelled state. Include the selected billing interval in the contact request. No payment provider integration is required by this finding.

**Backend task:** no new billing mutation endpoint is required. Preserve the effective status contract and supply the existing status/date consistently.

**Acceptance:** each lifecycle state has truthful wording and an appropriate usable action for the same tier, including an expired plan and a trial about to end.

### BQA-4 - P2: Actual Entitlements and Remaining Capacity Are Invisible

**Evidence: absent usage/remaining counters reproduced in browser; override mismatch confirmed by source.**

- `apps/business/components/subscription-page.tsx:23` declares `entitlements`, but the page never renders it. The current plan displays price, status, period, date and enabled module count only.
- `apps/business/lib/plans.ts:13` supplies hard-coded catalogue feature limits. These describe the catalogue, not this company's effective allowance.
- `apps/api/internal/httpapi/operations.go:294` returns limits from `plan_entitlements` only, without subscription overrides or usage.
- Enforcement at `apps/api/internal/httpapi/entitlements.go:26` applies valid overrides, and `:27` calculates current usage. Thus displaying the existing subscription response unchanged would still risk showing the wrong effective cap.

**Repro:** open `/subscription` as the supplied owner. The Pro comparison card lists 5,000 customers, 10 staff, 20 QR/NFC points and up to 3 branches, but the current subscription never shows used/limit/remaining. For override coverage, use a synthetic company with a nonstandard allowance and compare the displayed allowance with actual enforcement.

**Owner impact:** the owner cannot answer "how much room do I have before work stops?" or verify a specially agreed limit. API fields are not sufficient evidence that the feature exists in the UI.

**Bounded backend task:** return a small effective-capacity snapshot for customers, staff, branches, smart links and monthly messages using the same override and usage semantics as enforcement. Distinguish unlimited, disabled and unavailable; query failure must not become zero usage.

**Bounded frontend task:** show used/limit or unlimited and remaining capacity beside the current plan, plus the existing change-plan contact action. Keep catalogue allowances labelled as catalogue information.

**Acceptance:** default, overridden, unlimited, exhausted and unavailable snapshots display correctly; observed limits match enforcement without attempting production writes.

### BQA-5 - P2: Analytics Drill-Down Discards Period and Branch

**Evidence: reproduced directly in browser, corroborated by source.**

**Steps and result:** Overview -> select "7 дней" and "У парка" -> see 4 visits -> expand "Подробнее о бизнесе" -> click "Открыть аналитику". Destination is `/analytics` with **30 days / All branches**, displaying 43 visits. The link changes both the date scope and the branch scope.

- `apps/business/components/overview-page.tsx:247` links to bare `/analytics`.
- `apps/business/components/overview-page.tsx:335` keeps its selection in local state only.
- `apps/business/components/analytics-page.tsx:23` defaults a missing period to `month` (30 days), and `:24` defaults a missing branch to all branches.

**Owner impact:** the detail screen answers a different question from the chart that opened it. A reader can mistake the larger number for a discrepancy or a sudden increase.

**Bounded frontend task:** pass the selected scope in the drill-down URL, mapping `today -> today`, `7d -> week`, `30d -> month`, overview `month -> this_month`, and `branch -> branchId`. Keep the selected overview filters on return where practical within this component; do not redesign global navigation.

**Backend task:** none; existing analytics query parameters support the required scope.

**Acceptance:** each overview period plus each branch opens the equivalent analytics selection. Verify especially calendar month versus rolling 30 days.

## Coverage and Interpretation

The following records coverage and wording observations within those five tasks. It does not add implementation work items or claim usability-study results.

| Area | Observed / inspected | Interpretation and limits |
| --- | --- | --- |
| First screen | Overview immediately exposes four KPIs, scanner and campaign entry points; details are collapsed. | Layout rendered without visible overlap at the existing desktop viewport. Whether newcomers discover daily attention items is a usability hypothesis; no user was observed. |
| First-use wizard | Opened via section search, inspected program, appearance and QR steps. Default branch "На набережной" had no QR; selecting "У парка" correctly changed readiness to "QR Активен". | No program was published and no QR was created. Different branch readiness is expected, not reported as a bug. BQA-1 still needs a fresh points/discount fixture. |
| Visits vs purchases | Overview/Analytics use visits. `/loyalty` shows 92,800 KZT and average check 2,109 KZT, derived from sales. | A visit is not a confirmed purchase. The Sales tab is absent in the provided build. The phrase promising visits and revenue on the analytics link can confuse; no fabricated payment or purchase was inferred. |
| Returning vs repeat rate | Overview returning=3; Analytics returning=10; overview lifetime repeat rate=83%; Analytics period share=90.9%. | The first two labels need BQA-2. Lifetime customer share and period active-guest share are different measures; the 83/90.9 difference alone is not a numerical bug. Period wording is needed to make the distinction clear. |
| Rewards | Overview "Награды"=6; Analytics "Использовано наград"=1; credited bonuses=860, debited=0, current balance=960. | Source shows overview counts issued rewards, Analytics counts redeemed rewards. These totals are not expected to match. "Награды выданы" versus "использованы" would be clearer; this is wording judgment, not evidence of missing rewards. |
| Revenue and costs | Loyalty revenue is labelled "Выручка от лояльности"; its graph says revenue from program participants. Campaign detailed spend was inaccessible because the page returned an entitlement error. | Participant revenue is not proven incremental revenue caused by the program. `campaigns-page.tsx:729` labels modelled message/reward cost "Расходы"; this was source-only inspection, not a verified expenditure or payment. |
| Campaign daily action / error | Campaigns displayed "Рассылки недоступны на текущем тарифе", a Retry button, "SMTP неизвестно", and first-campaign creation controls. Pro subscription described email as available after setup. | This is observed access/setup ambiguity. The presence of creation controls does not prove a send is allowed. No campaign was created or sent. It is useful context for BQA-4's effective availability presentation. |
| Empty analytics | Today, 24 October in Asia/Almaty, displayed zero visits, zero active/returning guests, "Доля не рассчитана" and "За этот период посещений нет". | Passed visible distinction between zero events and unavailable data. It does not prove a fresh empty tenant behaves correctly on Overview. |
| Loading and failures | Overview source shows a skeleton and retry error; Analytics has loading, retry and query-bound data. Subscription waits for both subscription and modules before rendering any main content (`subscription-page.tsx:33`). | No network-outage or subscription-module-failure injection was performed. Do not claim those states passed a browser check. |
| Inactive program | `program-mechanics.tsx:330` has active/paused status and unpublished-change wording; `:357` changes a draft until publish. | Paused persistence and effects on live operations were not exercised. No claim that a paused program was tested end to end. |
| Demo | Synthetic company name visibly includes demo; wizard description explicitly says guests, purchases and rewards are fictional. Public `loyalty-demo.tsx:56` also explicitly labels demonstrations and uses local state. | Public demo inspected in source only. Owner statistics were not replaced with invented demonstration values by the reviewer. |
| Console | Limited inspection returned browser-extension warnings. | These are not attributed to Tappix; this was not a complete clean-console certification. |

## Verification Limits and Handoff

Browser proof consists of the `cua_repl` accessibility observations and inspected screenshots in the review session. Screenshot files were not written because the authorized filesystem output is this document only.

The custom-date automation attempt filled visible date inputs but left Apply disabled; this was not independently reproduced by natural keyboard entry, so it is not classified as an application defect. Today was used to verify the empty state instead. A detached-node error while the overview rerendered was resolved by reading fresh UI state; it is not a product finding.

No automated suites, builds or source mutation tests were run. No cross-tenant/security result is claimed by this reviewer. Main separately reported the anonymous-admin 401, owner-admin 403 and owner-analytics 200 matrix as passed.

Outstanding verification for implementers is limited to the five acceptance lists: fresh mode-aware launch, equal metric contracts and units, expired/trial renewal states, effective capacities, and preserved drill-down filters. The supplied synthetic fixture was not changed through business mutation actions.
