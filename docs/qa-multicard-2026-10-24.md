# Multi-card wallet QA, 2026-10-24

Scope: independent backend QA, followed by an explicitly authorized fix of the
pending-login/relink defect. Existing tests and unrelated work are preserved.
New tests use the disposable tenant fixture; no customer database, real email,
Telegram service, paid model, commit or deployment is involved.

Current status: the three original failing cases pass after the fix. The focused
race suite passes 33 top-level tests / 66 results including subtests, zero skips.
An intermediate wider API run had eight failing logic tests outside this fix;
that historical evidence remains below. Main subsequently integrated the logic
fixes: 291 top-level API tests passed, zero failed, one optional performance test
skipped. See `qa-wallet-release-2026-10-24.md` for the final integrated result.

## Backend contract for the UI

- `GET /api/v1/customer/cards` returns `data.cards` with `id`, `company`, `slug`,
  `points`, `visits`, and `data.verified`. Responses are `Cache-Control: no-store`.
- `X-Tappix-Card: <customer UUID>` selects a card on guest endpoints, including
  `/customer/me`, `/customer/wallet`, `/customer/history`, `/customer/rewards`,
  `/customer/email`, `/customer/telegram` and profile mutations. No header selects
  the original anchor. Selection does not mutate cookies or the session anchor.
  `/customer/wallet` supplies the selected card's `customerCode` for QR display.
- Email login (`/customer/email/login/request` and `/verify`), Telegram login
  code (`/customer/otp/request` and `/verify`) and Telegram wallet exchange
  (`/customer/telegram/exchange`) can establish a verified wallet identity.
  Same phone, profile email, name, PIN session, or an arbitrary card UUID cannot.
- A verified email or Telegram identity is the only shared boundary. Balances,
  visits, rewards and customer data are separate per company. No automatic
  traversal from email to Telegram through an intermediate card is permitted.
- The current session snapshots permitted company epochs and binding versions.
  Newly linked cards need a fresh channel login; ordinary refresh does not add
  cards. An unlinked/relinked card must not reappear in an old session.
- A blocked/deleted anchor company invalidates the entire session, including
  otherwise active secondary cards. This is an explicit current limitation,
  not an independent global consumer account. Blocking a secondary company
  only removes that card from the existing wallet; unblocking needs fresh login.
- This is a web wallet, not Apple Pay or a native Apple Wallet integration.
- The card list currently contains summary fields only, not logos/branding or a
  global guest account. The unique channel constraints allow one verified email
  or Telegram identity per company, but the same identity across companies.

Sources: `guest_wallet_cards.go`, `auth_sessions.go`, `company_sessions.go`,
`customer_email.go`, `whatsapp_otp.go`, `telegram_wallet_login.go`, and the earlier
`docs/guest-multicard-wallet.md` contract. Channel uniqueness is also enforced in
migrations 000051 and 000052.

## Execution

First run confirmed the existing pending-login/relink gap for email codes and
Telegram wallet links: a credential issued before unlink/relink returned HTTP
200 and issued guest cookies, then listed both synthetic cards. This does not
require or demonstrate guessing a code: possession of the unexpired credential
is a prerequisite. Already-created session revocation tests passed.

The first run also exposed two mistakes in the new QA tests, not application
bugs: profile updates reject unknown identity fields with HTTP 400, and the
Telegram fixture extracted digits from the tenant slug rather than the code.
Those assertions/fixture parsing were corrected before the second run.

## Original Finding: Pending Login Survives Relink

This was the already-noted pending-proof risk, reproduced for all three channels,
not a claim that random IDs allow access. The reproduction described here is the
pre-fix result; the corrected behavior is documented below.

1. Issue a real application login credential while the original binding exists.
   Email delivery is replaced with a local function, Telegram OTP delivery with
   a local HTTP test server. Telegram wallet links use the actual issue method.
2. Delete the anchor binding and recreate it for the same identity with a newer
   timestamp, without redeeming the pending credential in between.
3. Redeem the original credential. Expected HTTP 401 with no cookies; observed
   HTTP 200 and three guest cookies for email, Telegram link and Telegram OTP.
4. The resulting authenticated session can list both synthetic linked cards.
   All three positive-control logins before relink also worked.

Prerequisites: possession of a valid, unused credential and relink within its
remaining lifetime. Email/Telegram OTP records live five minutes; Telegram wallet
links live two minutes. No credential guessing, external compromise, real
customer access or exploit of expired credentials was demonstrated.

Root cause: pending records do not pin the channel-binding generation. Redemption
checks the current identity value, then `issueTokens` snapshots the new binding.
Already-created sessions do pin binding versions, so their passing revocation
tests do not cover this gap.

Relevant source locations:

- `apps/api/internal/httpapi/customer_email.go:106`: pending email record;
  `customer_email.go:173`: value-only recheck followed by session issuance.
- `apps/api/internal/httpapi/telegram_wallet_login.go:44`: pending link record;
  `telegram_wallet_login.go:74`: value-only recheck.
- `apps/api/internal/httpapi/whatsapp_otp.go:80`: pending Telegram OTP record;
  `whatsapp_otp.go:116`: value-only recheck.
- Reproduction: `TestQAMulticard20261024PendingProofRejectsRelink` in the new
  `apps/api/internal/httpapi/qa_multicard_20261024_test.go`.

## Implemented Fix

- `customer_email.go`: the login query captures `verified_at` and company
  `auth_epoch` alongside the customer. The pending OTP contains their version.
  Email confirmation keeps its original separate purpose and does not gain login
  authority or require a previously existing binding.
- `whatsapp_otp.go`: Telegram OTP issuance captures `linked_at` and company epoch;
  redemption requires the version and a Telegram identity. The older no-identity
  fallback no longer creates an ordinary guest session from an obsolete OTP.
- `telegram_wallet_login.go`: link issuance reads the active binding and epoch
  before storing the pending token. Exchange requires the pinned version.
- `guest_wallet_cards.go`: a shared `guestLoginVersion` and a narrow issuance
  helper reject absent/empty legacy versions and pass the original version to
  the existing session lifecycle. No new login flow or permission was added.
- `auth_sessions.go`: before identity validation, the pending version is compared
  with the anchor company epoch and installed as the expected credential version.
  The current binding is compared against that version, not adopted as new proof.
  Existing session-publication snapshot validation preserves the same version.

The binding/epoch capture is part of the original issuer query rather than a later
identity lookup that could silently adopt a concurrent relink. No migration is
needed: existing binding timestamps and company epochs are reused.

A binding change after the final PostgreSQL snapshot can still race Redis
publication. A resulting token retains the **old** generation and is rejected on
the first authenticated request and refresh; it cannot adopt the new binding.
The deterministic tracer tests exercise both the identity-read boundary and the
post-snapshot boundary for email and Telegram.

## Verification Before Fix

- Disposable PostgreSQL 16 / Redis 7, all tenant-fixture migrations, source
  mounted read-only into the Go race runner. No host database ports published.
- Focused `go test -race -count=1 -json`: **17 top-level tests: 16 passed, one
  failed**. Including subtests: 32 pass results, four fail results (one parent
  plus its three channel subtests), zero skips. No race detector warnings.
- Existing wallet/channel/session/company-revocation tests all passed. New tests
  also passed for identical unverified phone/email, no session upgrade by later
  confirmation, new-card exclusion across refresh, selected-card profile update,
  rejected body IDs, foreign selected-card denial and unchanged session anchor.
- This is a targeted suite, not a full project regression, frontend/browser
  review, pricing study or evidence of actual market demand.
- The red regression test kept the secure expected result (401), without skips
  or inverted assertions. Its three channels now pass after the implementation.
- Temporary test containers, network and databases were removed by the harness.
  No deployment, commit or customer-data change was performed.

Reproduce from repository root using the existing ignored local harness:

```sh
env GO_TEST_PATTERN='Test(QAMulticard20261024|GuestWallet|GuestSession|TenantGuestMulticard|TenantGuestRecovery|CompanyBlockPermanently|CompanySessionEpoch|CustomerEmailIntegration|CustomerOTPAtomic)' TEST_RESULT_PATH=artifacts/ai-detectives-20261024/qa-multicard-20261024-final.jsonl node artifacts/ai-detectives-20261024/regression.mjs
```

Result artifact: `artifacts/ai-detectives-20261024/qa-multicard-20261024-final.jsonl`
(ignored, synthetic test output). Do not point opt-in fixture environment variables
at application data; the fixture requires `tenant_isolation_test` explicitly.

## Verification After Fix

- Focused Go race run: 33 top-level tests / 66 passing results including subtests,
  zero failures, zero skips and no race-detector warnings.
- Original email / Telegram OTP / Telegram-link relink cases: HTTP 401, no cookies.
- Fresh login after relink still succeeds and exposes the expected two own cards.
- Missing and empty legacy versions fail closed. A legacy Telegram OTP lacking
  its Telegram identity does not fall back to single-card login.
- One wrong OTP attempt preserves the version and permits the subsequent correct
  code. Successful or rejected stale credentials cannot be redeemed again.
- Blocking/unblocking the anchor company invalidates pending credentials through
  its durable epoch; freshly issued credentials work afterwards.
- Deterministic changes during identity validation and after binding snapshot do
  not produce a usable or refreshable session for the new binding generation.
- Existing confirmation, cookie, channel revocation, multi-card selection and
  Telegram linking tests pass without changing existing tests.
- Scoped `git diff --check`, Go formatting checks and a redacted Gitleaks scan of
  these changes and the new test/report passed. This is not a history-wide scan.

Focused artifact:
`artifacts/ai-detectives-20261024/qa-multicard-20261024-fixed.jsonl`.

### Intermediate Wider API Regression

`go test -race -count=1 -json ./...` completed against another disposable
PostgreSQL/Redis instance: **283 top-level tests passed, eight failed and one
existing optional performance test was skipped**. Including subtests, there were
1153 passing results, 24 failing results and one skip. No race warnings occurred.

Every failing result was from the concurrently added
`qa_logic_review_20261024_test.go`, outside this task's file ownership:

- `TestQALogicExpiredSubscriptionReadsMatchWriteGate`
- `TestQALogicPartnerRetryReturnsOriginalSuccess`
- `TestQALogicPartnerSourceCompanyCheckedInTransaction`
- `TestQALogicPartnerReplayAfterExpiryAndPayloadMismatch`
- `TestQALogicPartnerConcurrentReplayAndMismatch`
- `TestQALogicPartnerConcurrentCompanyBlock`
- `TestQALogicSubscriptionReadStatesBeforeAndAfterSweep`
- `TestQALogicPartnerCannotCreditUnavailableCompany`

These failures are not waived or repaired here. The main/logic owner must assess
them against its parallel implementation before release. All existing auth and
wallet tests and all new multi-card tests passed in this wider run. The skipped
test was `TestSummaryPerformance`, not a security test.

Full artifact: `artifacts/ai-detectives-20261024/qa-multicard-20261024-full.jsonl`.
Both runs finished, and their owned containers, volumes and networks were removed.

## Rollout Conditions

Update all API / Telegram issuer processes together; old verifier instances do
not enforce the new version. Old pending OTPs/links deliberately require a fresh
request after deployment (their previous maximum lifetimes were five/two minutes).
Already established valid sessions keep their existing format and behavior.
No deployment was performed by this task; running applications remain unchanged.
