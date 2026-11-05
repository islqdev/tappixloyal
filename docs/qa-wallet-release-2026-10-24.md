# Wallet and logic QA release, 2026-10-24

Three delegated reviews covered business logic, multi-card authorization, and
pricing/demand. These are AI perspectives, not independent customer interviews
or proof of market demand. Main reviewed the changes, tested the UI, ran the
integrated backend suite and updated only the local stand.

## Delivered

- A visible guest "My cards" row, business-name search, active-card indicator,
  separate balances/visits, loading/failure/retry states and a 15-second timeout.
  Closing the dialog aborts pending requests and ignores late responses. The
  existing verified-channel enrollment process is exposed, not replaced by
  arbitrary card-ID attachment.
- Pending email/Telegram login credentials now retain the binding generation
  and company authentication epoch from issuance. Unlink/relink and company
  block/unblock invalidate old credentials; fresh legitimate login still works.
  Legacy unversioned pending credentials require a new request. Existing valid
  sessions retain their format. See [channel QA](qa-multicard-2026-10-24.md).
- Expired, cancelled and missing subscriptions no longer appear as new trials
  to the owner or administrator. The displayed expiry also works before the
  lifecycle worker runs. This fixes misleading reads, not a proven free extension.
- A company cannot create an offer funded by another company. Cross-company
  partner redemption is deliberately disabled, including legacy offers and
  historical-success retries. Existing balances/history are not reversed.
  Creating an own-funded offer remains possible but does not enable redemption;
  do not advertise partner redemption as available. No new cross-company sale
  access or approval workflow was introduced. See [logic QA](qa-logic-2026-10-24.md).
- Owner/employee QR lookup, visit and bonus endpoints reject the other company's
  card in both directions even with an accepted partnership. Own-card lookup
  passes. This is a server-boundary check, not a physical camera test.

## Verification

| Check | Result |
| --- | --- |
| Full API `go test -race -count=1 -json ./...` | 291 top-level tests passed, 0 failed; 1 optional performance test skipped |
| API results including subtests | 1,186 passed, 0 failed, no race-detector warnings |
| Frontend unit suite | 387 passed across 46 files, including 9 card-picker tests |
| Architecture | 11 tests passed; 62 existing global CSS files, no duplicate rules |
| Design tokens/cascade, ESLint, TypeScript, production API/web builds | Passed |
| Full `npm audit` | 0 known vulnerabilities; not proof of absence of application flaws |
| Gitleaks v8.30.1, redacted stdin scan of scoped diff/new source and reports | Exit 0, no leaks found; output retained locally |
| Fresh local full backup and disposable restore verification | Passed; working set has 0 uploaded files; external copy not configured |
| Local update health | API health, business login and welcome returned success; API/web containers healthy |

The API harness created isolated PostgreSQL 16 and Redis 7 containers with no
published ports, applied migrations and used synthetic fixtures. All tests had
their dedicated database/Redis settings. `TestSummaryPerformance` is the single
optional skip; this is not a load/capacity certification. Test resources were
removed after completion. No real email, Telegram message or paid model was used.

Browser QA used the real guest wallet/picker components and the complete global
CSS, with a loopback-only synthetic HTTP fixture. Verified card A/B switching,
distinct balances and QR codes, selected-card history, search, add-card guidance,
Escape dismissal and light/dark layouts. At actual 319 CSS pixels, long names and
seven-digit balances stayed within the viewport. Desktop was also checked.
The fixture server was stopped. This is not a full production browser E2E suite
against real provider login. After update, the real guest login page was checked.

Local evidence, excluded from Git:

- `artifacts/wallet-qa-20261024/go-full.jsonl`
- `artifacts/wallet-qa-20261024/gitleaks-redacted.log`
- `artifacts/wallet-qa-20261024/full-backup-result.private.json`
- Browser fixture source in `artifacts/wallet-qa-20261024/`

## Local rollout

URL: `http://localhost:19088/customer`.
API/web images: `tappix-stage-api:wallet-qa-20261024` and
`tappix-stage-web:wallet-qa-20261024`. Both replaced the prior
`security-20261024` images; those images remain available for rollback.
No schema migration, working-data cleanup, key rotation or Git commit/push was
performed in this task. Existing volumes, environment and port isolation were
preserved. API is loopback-only on 19080; PostgreSQL/Redis publish no host ports.

The ignored deployment configuration is
`artifacts/wallet-qa-20261024/compose.private.json`; the previous configuration is
`artifacts/security-fixes-20261024/compose.private.json`. These contain local
secrets and must not be published. Rollback would also roll back the new security
checks, so it is not a safe public-release alternative to fixing a regression.
Update all API/Telegram issuers and verifiers together in a future deployment.

## Remaining decisions and limitations

- Multiple cards use the same verified email or Telegram identity, never just a
  matching phone/name. A fresh channel login is required to see a newly linked
  card. Balances, rewards, QR and consent remain separate per company.
- The session still has an anchor business. Blocking that business invalidates
  the entire session; a standalone global consumer account needs a separate
  design. This is a web wallet, not native Apple Wallet or Apple Pay.
- Independent encrypted offsite backups remain unconnected. Local restore
  success does not protect against loss of the original machine.
- `past_due` grace duration is still a business-policy decision. Public marketing
  says 9,900 KZT in places while the configured Start catalog says 9,990 KZT.
  Prices/paid features were not changed as part of the pricing review.
- Demand is unproven. Proposed pilot: seven days then Start 9,990 KZT/month,
  Pro 14,990, Business from 24,990 subject to scope. See
  [pricing evidence and unit economics](pricing-pilot-2026-10-24.md).
- This is a scoped QA/security improvement, not a guarantee of no vulnerabilities,
  production readiness, disaster recovery or profitability.
