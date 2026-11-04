# Guest Multi-Card Wallet

Approved scope: a guest can browse cards from multiple businesses after proving
ownership through the same Telegram account or verified email. This is a web
wallet, not Apple Pay or an Apple Wallet integration.

## Boundary

Keep customer records, balances, rewards and QR codes tenant-scoped. Never match
by name, unverified email or phone. A session receives a wallet identity only
after successful channel authentication. PIN/registration/legacy sessions retain
single-card access. Do not traverse from one channel to another through a card.
Recheck the channel binding for both the anchor and selected card on every
cross-card request. Deleted customers and inactive/deleted companies are excluded.

Card selection is an explicit request header, not a cookie mutation. This keeps
requests from different browser tabs isolated. Existing session revocation and
refresh remain authoritative. Channel settings apply to the selected card.
An unavailable list must show an error and retry, never a fabricated empty wallet.

## Interface

"Мои карты" opens a compact list with business name, balance and visit count.
Selecting a card reloads its profile, reward summary, history and QR together.
Telegram/email remain in "Настройки карты". New cards are obtained from a
business registration link; existing cards become visible after linking the same
channel and logging in through that channel. No arbitrary customer-ID attachment.

## Verification

Test two tenants, distinct QR/balance/history, unrelated and unverified identities,
PIN-only sessions, tampered targets, revoked links, inactive companies and logout.
Test selection, failure/retry, settings scope and both themes on mobile/desktop.
Real provider delivery is separate from local integration tests. Work only on
isolated test databases and QA; leave the working 8088 deployment unchanged.

Status: implemented on QA 19088. The anchor business must remain active in
this first version; changing this needs an independent account/session model.

## Delivered Contract

`GET /api/v1/customer/cards` returns `{cards, verified}` with card ID, company,
slug, points and visits. It uses the anchor session, never a persisted client list.
`X-Tappix-Card` selects a card on authenticated customer requests. The server
validates the original session, its channel proof and the selected membership
before changing the request identity. It does not rotate cookies on selection.
The allowlist for existing CORS origins now includes that header. Guest responses
use `Cache-Control: no-store`.

Proof is stored in Redis session data, not the JWT or browser storage. Email
login, Telegram wallet exchange and new Telegram OTPs establish it. Existing
sessions require another channel login. Since the 2026-10-24 hardening, pending
OTPs/links without a binding version require a fresh request; they do not fall
back to single-card login. Confirmation of an email alone does not widen an old
session: log in through the confirmed channel to obtain wallet access.

Balances, QR, history, rewards and settings continue through existing endpoints.
No schema migration or merging of customer records is required. Channel consent
and subscriptions stay per business. Removing a binding immediately prevents
new cross-card requests; an already rendered screen is not remote-wiped.

## Evidence

- All 299 frontend unit tests and `go test ./...` passed (optional unrelated
  integration suites without their dedicated environment remain skipped).
- `TestGuestWalletIntegration` passed with disposable PostgreSQL and Redis:
  email and Telegram identities, two own cards, third-party denial, blocked
  business, revoked target/anchor binding, refresh, logout and unverified session.
- 65 browser cases passed on QA across desktop and four phone widths, including
  both themes, selected-card connection settings, independent QR/history/balance,
  list retry and accessibility. Browser data is synthetic, intercepted API data;
  server authorization is independently tested against real PostgreSQL/Redis.
- Evidence directory: `/private/tmp/tappix-multicard-release`.
- Both production images compile. Lint: zero errors, five existing warnings.
- No real Telegram/email message was sent by these checks.

QA images: `tappixpr20260928-api:multicard-20261003` and
`tappixpr20260928-web:multicard-20261003`. Original API/web environment, ports,
uploads volume, healthchecks and restart policies were preserved. Working 8088
was not updated. Rollback images: API `operations-20261001`, web
`wallet-dock-20261003` under the same image repositories.

## 2026-10-24 Update

The earlier evidence and image names above describe the initial release, not the
latest deployment. The current QA report is `qa-wallet-release-2026-10-24.md`.

The card picker is now a visible "Мои карты" row below the guest header. It shows
separate balances and visits, an active-card indicator, business-name search,
loading/error/retry states, and the existing verified-channel instructions for
obtaining another card. Failed requests time out after 15 seconds; closing the
dialog cancels pending work and ignores late responses. No native payment card,
Apple Pay integration or arbitrary-ID card attachment was added.

Pending email and Telegram credentials pin the original binding version and
company authentication epoch. Unlink/relink or company block/unblock invalidates
them. Existing live sessions retain their format; all issuers and verifiers must
be updated together. See `qa-multicard-2026-10-24.md` for tests and race boundaries.
