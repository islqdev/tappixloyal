# Route asset experiments, 2026-11-05

## Overview CSS moved out of the root bundle

`apple-overview.css` used to load in the root layout on every route. Its rules
now live in `overview-base.module.css`, imported by the owner overview only.
The root's scoped class has the same specificity; `:where()` preserves the
specificity of the few formerly unqualified descendant selectors. Existing
global class names remain available to dark-theme overrides and E2E selectors.

Production builds were captured on the same Mac/Chromium with fixed synthetic
visual data, identical time, 1440/375 viewports, and light/dark themes. All 16
before/after PNGs were pixel-identical. No live tenant API was used.

| Route | Decoded CSS before | Decoded CSS after | Difference |
|---|---:|---:|---:|
| `/login` | 463100 B | 446517 B | -16583 B |
| `/welcome` | 546457 B | 529874 B | -16583 B |
| `/loyalty` | 477874 B | 461291 B | -16583 B |
| `/` | 470800 B | 470688 B | -112 B |

These are decoded stylesheet bytes, not compressed network bytes or a claimed
load-time improvement. The overview's JS grew by 125 B due to the module class
mapping. Other tested routes' JS was unchanged. The change is retained because
the unrelated CSS is demonstrably absent and rendered output is unchanged.

Repeat with a production fixture server on `127.0.0.1:19110`:

```sh
PERF_ASSET_OUTPUT=artifacts/performance/routes-capture \
node tests/performance/route-assets.cjs
```

The capture helper mocks every API response using committed synthetic visual
fixtures and writes screenshots plus a metrics JSON to ignored artifacts.

## QA update of PR 48

The QA database and uploads were backed up before replacing API/web images with
`4b1e539`. Additive migrations 000055–000057 were applied. Health reports schema
000057, PostgreSQL/Redis/workers OK. The original images remain available for
rollback. No customer records were deleted.

Under the same 390×844, 4× CPU and slow-network profile, the updated QA run gave:

| Scenario | Ready time | LCP | API requests |
|---|---:|---:|---:|
| Welcome | 1007 ms | 956 ms | 0 |
| Login | 950 ms | 920 ms | 0 |
| Owner overview | 2221 ms | 1972 ms | 5 |
| Owner analytics | 2282 ms | 2200 ms | 4 |
| Login → dashboard | 941 ms | not applicable to SPA transition | 6 |

All five scenarios had zero captured HTTP/API, network and page errors. The
analytics request count decreased from 5 to 4. Overview remains at 5 because
the new build also displays a separate subscription/capacity summary. A single
run does not establish a statistically significant latency improvement.

Approach: [Next.js CSS Modules](https://nextjs.org/docs/app/getting-started/css)
and [lazy loading](https://nextjs.org/docs/app/guides/lazy-loading), checked
2026-11-05. Root request rendering and CSP nonces are retained.

## MFA QR generator loaded on demand

The regular login page imported `qrcode.react` although it only renders a QR
while enrolling a platform administrator in MFA. `next/dynamic` now loads that
renderer when the enrollment form is shown. The manual enrollment secret and
code input remain available while the QR renderer loads.

On the same fixture capture, decoded login JavaScript decreased from 511356 B
to 499874 B (-11482 B). Overview/welcome JS stayed unchanged; loyalty changed by
39 B of bundler metadata. All 16 captured screenshots remained pixel-identical.
The MFA enrollment/re-authentication regression test passes with asynchronous
QR loading. This is an asset-size result, not a measured production INP gain.

## Query plan measurement

`TestSummaryPerformance` ran in a separate restored database named
`tappix_performance_20261105`. It generated 100000 visits and 10000 customers,
then issued 100 analytics reads with 10 concurrent readers. Results:
`p50=109.46 ms`, `p95=131.82 ms`, `max=149.59 ms`. The EXPLAIN plan used
`visits_branch_created_idx`; reading almost all customers used a sequential
scan, which is appropriate for that fixture's selectivity. A window sort spilled
about 4.9 MB to temporary storage. No extra index or global work_mem increase
was applied: neither has a demonstrated benefit for this measured workload.

The numbers measure the database/read module, excluding HTTP middleware,
network and browser rendering. The disposable fixture cleaned up its generated
tenant after the test.
