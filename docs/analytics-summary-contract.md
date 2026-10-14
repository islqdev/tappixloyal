# Analytics summary contract

Backend/frontend handoff, 2026-09-30. Additive endpoint; legacy routes remain.

`GET /api/v1/analytics/summary?period=month&branchId=<uuid>`

Bearer authentication and `analytics.read` required. Tenant comes only from identity.
`period`: `today`, `yesterday`, `week` (7 days), `month` (default, 30 days),
`quarter` (90 days), `this_month`, `previous_month`, `custom`.
Custom requires inclusive local dates `from=YYYY-MM-DD&to=YYYY-MM-DD`, at most
366 calendar days, no date after today. Presets include today where applicable.
Previous period has the same number of calendar days immediately before the current
period, even across DST. Calendar boundaries are returned unchanged; every event
query also excludes timestamps after `asOf` (current day is partial).

```ts
type Metric = {
  value: number | null;
  previous: number | null;
  scope: "branch" | "company";
  state: "ready" | "no_data" | "unavailable";
};
type Period = { from: string; toExclusive: string; timezone: string };
type AnalyticsSummary = {
  period: Period;                 // RFC3339 instants, company timezone
  previousPeriod: Period;
  asOf: string;                   // RFC3339 snapshot cutoff
  scope: { type: "branch" | "company"; branchId: string | null };
  capabilities: {
    bonusRewards: boolean;
    bonusBalance: boolean;        // bonus_liability.read required
    sales: boolean;               // POS backend flag + active Pro tier; see below
  };
  metrics: {
    visits: Metric;
    activeGuests: Metric;
    returningGuests: Metric;
    returningShare: Metric;       // percent 0..100, null when activeGuests=0
    newRegistrations: Metric;     // always company scope
    bonusCredited: Metric;        // company scope; period ledger credits
    bonusDebited: Metric;         // company scope; period ledger debits
    rewardsRedeemed: Metric;      // company scope; redeemed_at events
    bonusBalance: Metric;        // company scope; current only, previous=null
  };
  series: Array<{
    date: string;                // YYYY-MM-DD in company timezone, zero-filled
    visits: number;
    firstVisits: number;
    repeatVisits: number;
  }>;
};
type Response = { success: true; data: AnalyticsSummary };
// Errors use existing {success:false,error:{code:string,message:string}} envelope.
```

Returning guests have at least one selected-period visit with an earlier visit
in company history, including an earlier visit inside the selected period.
First/repeat ordering is `(created_at,id)` across all company branches, followed
by the selected branch filter. Historical visits and registrations of soft-deleted
customers remain counted; no customer PII is returned. Visits must belong to the
tenant, with a customer and branch belonging to that tenant.

`sum(series.visits) == metrics.visits.value`; each row's first + repeat equals visits.
All data uses one read-only repeatable-read snapshot. Counts/amounts with no events
are numeric zero and `no_data`; ratios without a denominator are null. `state`
describes the current value; previous values remain available independently.
No percentage growth field: UI can compare absolute values when previous is zero.
Unavailable values are null, never fabricated zero. Bonus balance is the sum of
stored current balances of non-deleted customers, not a period flow or money.
Ledger/reward sources cannot reliably identify every redemption branch, so all
bonus/reward metrics explicitly remain company-wide even with `branchId` selected.

Sales are not queried by the core summary. `capabilities.sales` means the optional
scoped endpoint below is enabled, not that sales records necessarily exist. No
network calls or cache are added. Existing financial reports remain available.

401 unauthenticated; 403 denied permission/tenant access; 404 unknown, malformed,
deleted or foreign branch (same response); 422 invalid period; 500 database or
invalid company-timezone error. A query/scan/iteration/commit failure returns an
error, never a successful zero-filled result. Response is `Cache-Control: no-store`.

## Optional Sales Tab (Frontend Handoff Update)

`GET /api/v1/analytics/sales-summary` accepts the exact same query parameters and
returns the same envelope with the following `data`:

```ts
type AnalyticsSalesSummary = {
  period: Period;
  previousPeriod: Period;
  asOf: string;
  scope: { type: "branch" | "company"; branchId: string | null };
  currency: string | null;
  unavailableReason: "mixed_currencies" | null;
  metrics: { revenue: Metric; transactions: Metric; averageCheck: Metric };
};
```

Frontend: keep Sales accessible when `POS_INTEGRATIONS_ENABLED`, subscription
tier `pro`, and summary `capabilities.sales` permit it. Load the sales endpoint
independently with the same selected filters. Its snapshot/asOf is independent of
the main summary. Empty sales return transaction/revenue zero (`no_data`), average
check null; show an empty state, not fabricated revenue. Mixed currencies across
the two compared periods return unavailable revenue/averageCheck with null values
and `mixed_currencies`; transaction counts still work. Only completed, non-sandbox
sales with `occurred_at <= asOf` count. Revenue is `net_amount`, average check is
revenue/transactions. No currency conversion, LTV, or purchase-retention claims.

Backend enforces the existing `analytics.read` permission on both summary and sales
routes, matching `/analytics/business`. For an authorized summary response,
`capabilities.sales` reflects only the POS flag and Pro tier; no additional
permission or migration is required. The sales route additionally enforces
`TAPPIX_POS_INTEGRATIONS_ENABLED=true`, and latest active/trial/past_due subscription
normalizing pro/business/enterprise to Pro. Disabled flag gives 503; missing tier
gives 403. `bonus_liability.read` remains required for the separate legacy liability
report. Keep `/analytics/business` and `/analytics/bonus-liability` accessible for
their existing lifetime/windowed reports; label them company-wide with their own
time windows instead of implying the new filters apply to those legacy reports.

## Optional Audience Tab (Frontend Handoff Update)

`GET /api/v1/analytics/audience` accepts the same period/from/to/branchId parameters.
Requires `analytics.read` and `customers.read` because the top list contains names.
Load independently when opening the audience tab; it must not block summary.

```ts
type AnalyticsAudience = {
  period: Period;
  previousPeriod: Period;
  asOf: string;
  scope: { type: "branch" | "company"; branchId: string | null };
  topGuests: Array<{ customerId: string; firstName: string; lastName: string; visits: number }>;
  peakHours: Array<{ weekday: number; hour: number; visits: number }>;
  currentSegments: {
    scope: "company";
    inactiveSince: string; // RFC3339 local midnight 45 calendar days before today
    frequentGuests: Metric; // >=5 lifetime visits, current non-deleted customers
    loyalGuests: Metric;    // >=10 lifetime visits, subset of frequent
    atRiskGuests: Metric;   // >=1 lifetime visit, latest visit < inactiveSince
  };
};
```

`topGuests` contains at most 10 guests, ordered by selected-period visit count
descending then customerId. Soft-deleted historical guests retain counts with
blank names. `peakHours` contains only nonzero bins, sorted weekday/hour, Sunday=0,
Monday=1 ... Saturday=6; hour=0..23 in company timezone. Both respect selected
branch and period and exclude future events. Current segments are company-wide,
calculated from actual valid visit history as of the snapshot, not stored counters;
their metrics always have previous=null. Do not present them as filtered period
counts. Campaign/referral outcomes remain accessible on their dedicated pages and
legacy routes; they are not inferred from visits in these new endpoints.

## Opt-in Performance Fixture

`ANALYTICS_PERF=1 TEST_DATABASE_URL=<disposable migrated database> go test -count=1 -v ./internal/httpapi -run '^TestSummaryPerformance$'`

Creates and cleans its own tenant, 10k customers and 100k visits spread across 59
days. Runs 100 complete summary reads with ten concurrent readers and prints
p50/p95/max plus EXPLAIN ANALYZE BUFFERS for the visits query. This measures the
database/read module, excluding HTTP/auth overhead. The 500 ms p95 target is
reported, not assumed; `ANALYTICS_PERF_ENFORCE=1` explicitly turns it into a failing
threshold. Do not run against production or the canonical shared golden fixture.
