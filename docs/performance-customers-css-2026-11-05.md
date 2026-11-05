# Customer styles loaded with the customer screen

The customer screen's base rules previously loaded from the root layout on every
route. They now load through `customers-base.module.css`, scoped to the existing
main element with zero-specificity `:where()`. Shared table rules retain their
original global cascade position. No style overrides were deleted based only on
coverage of one route.

## Repeated local comparison

Production builds before and after the change used `NEXT_PUBLIC_API_URL=/api/v1`.
`tests/performance/route-assets.cjs` captured login, welcome, owner overview,
loyalty, and customers at 1440 and 375 pixels in light and dark themes. API data,
clock and browser were identical fixtures; these are not production measurements.

| Route | Decoded CSS before | Decoded CSS after | Difference |
|---|---:|---:|---:|
| `/login` | 446,517 B | 438,126 B | −8,391 B |
| `/welcome` | 529,874 B | 521,483 B | −8,391 B |
| `/` | 470,688 B | 462,297 B | −8,391 B |
| `/loyalty` | 461,840 B | 463,310 B | +1,470 B |
| `/customers` | 461,840 B | 463,310 B | +1,470 B |

All 20 before/after screenshots have identical decoded pixel bytes. No page errors
or horizontal overflow were observed. JS is unchanged on login, welcome and
overview; customer/loyalty bundles gain 81 decoded bytes. Module scoping adds CSS
selector bytes on routes sharing the customer bundle, so this is a reduction of
unrelated global assets, not a claim that every route gets smaller.

Ignored local evidence: `artifacts/performance/customers-before/` and
`artifacts/performance/customers-after/` (metrics JSON and PNGs). Repeat with a
production server on port 19110 and `PERF_ASSET_OUTPUT` set to a fresh directory.
Production build, style architecture, token and cascade checks passed. CI's
independent Linux visual suite remains required before merge.
