# Guest wallet: product-preview parity

## Scope

The active `/customer` screen now follows the marketing phone reference:
Tappix header, guest name, tenant reward card, reward details, last visit and
three bottom actions. The central QR action is a raised circular button with
a surface-colored cutout in the navigation divider. It opens the existing
real customer QR dialog on every tab; it is not an illustrative code.

Rewards remain reachable from the gift row. Telegram, email recovery,
installation, referral and sign-out live in the card settings reached from
the header. Neither authentication nor reward/bonus mutation logic changed.
The last visit comes from the existing `customer/me.lastVisit` field, which
the API derives from visits. Ledger activity is not substituted for a visit.
No visit date means an honest empty state; full bonus history is unchanged.

## Avatars

Eight original vector portraits, four masculine and four feminine, are
bundled in `GuestAvatarPicker`. The name initial remains until a choice is
made. There is no upload control or user-provided image URL. Only an allowlisted
preset ID is accepted from storage.

This is a device-local appearance preference, not a server profile field.
`tappix:guest-avatar:<companySlug>:<customerId>` isolates accounts; the wallet
code is used only when the profile ID is unavailable. Clearing browser storage
resets the avatar, not the loyalty balance. The picker states that the choice
is for this device. Storage failures preserve the in-memory choice and show
the persistence limitation. Theme storage is unchanged.

## Verification

Unit coverage includes eight-option selection, absence of uploads, account
isolation, remount persistence, invalid stored IDs and blocked storage.
Browser coverage includes both themes, pale tenant colors, 320/375/390/430px
and desktop, circular centered QR geometry, keyboard focus/Escape, avatar
dialog accessibility, real visit timestamps, empty visits and channel recovery
through the new settings entry point. The marketing image is recaptured from
the real component with synthetic example data.

Final post-deployment evidence: `/private/tmp/tappix-wallet-dock-release`.
QA image: `tappixpr20260928-web:wallet-dock-20261003`.
Rollback: `tappixpr20260928-web:wallet-refresh-20261002`.
Only QA web on 19088 is updated. API, databases and working 8088 are untouched.
Mocked browser checks do not certify real Telegram/email delivery or NFC.

Production build/TypeScript and all 298 component tests passed. The 60
browser cases in the verification directory passed. Design tokens, cascade
and diff whitespace checks passed. Lint has no errors and five unchanged
navigation warnings outside this work.

Settings checks wait for channel status to finish loading and CSS transitions
to settle before measuring contrast. Both themes pass the same WCAG AA checks
as the card and avatar picker. An absent next loyalty level is omitted instead
of displaying an empty target; this has a component regression test.

Some earlier temporary compose overrides were no longer present. The running
web container was inspected: its environment, healthcheck, restart policy,
network and lack of mounts/port bindings match the base compose web service.
It was recreated with the base compose plus the new image override, using
`up -d --no-deps --no-build web`. Do not use that reduced configuration to
recreate the other services; their existing QA settings must be retained.

## Guest motion and reward feedback (2026-10-03)

The live wallet has finite 220ms tab entrances, a 240ms QR entrance, a 440ms
stamp confirmation and short press feedback. Newly filled stamps remount
individually; background data refreshes do not restart the whole screen.
`prefers-reduced-motion` disables these animations and replaces confetti with
the same readable milestone message. No animation library was added.

A celebration requires a server-confirmed stamp program, configured reward,
`eligible=true`, full progress and a positive cumulative visit count divisible
by the configured target. Five visits do not celebrate a six-visit program.
Thirty non-interactive CSS particles run once; feedback disappears after 3.8s.
The message confirms the target, not reward issuance. Bonus and discount
programs do not use the stamp milestone effect.

The latest celebrated target/cycle is stored under
`tappix:guest-celebration:<companySlug>:<customerId>` (wallet code fallback).
It is device-local decoration, not a server entitlement or balance. Reopening
the same milestone does not celebrate again. Clearing storage or using a new
device can replay it; blocked storage falls back to memory for this page.
The effect waits until the home tab is visible and QR is closed.

QR close, page focus and returning to a visible browser tab refresh the
existing four wallet GET endpoints. A 10-second poll runs only with QR open
and the document visible. Requests cannot overlap; a refresh requested while
another load is pending is coalesced into one subsequent refresh. This avoids
losing the visit update when QR closes during an older request. Unmount aborts
pending loads. Background failure retains the last snapshot with an explicit retry
notice; confirmed authentication failure still returns to login. There are
no new visit, reward or bonus writes. Polling is used instead of introducing
a push connection for this narrowly scoped improvement.

Verification: 306 frontend tests pass, including configured-target checks,
per-card storage, StrictMode, storage failure, reduced motion and polling
lifecycle and the QR-close/in-flight-request regression. Production
build/TypeScript, design-token and cascade checks pass.
Lint has zero errors and the same five unrelated navigation warnings.
All 75 browser cases passed on desktop and 320/375/390/430px viewports.
Browser evidence: `/private/tmp/tappix-guest-motion-tests-20261003`.
After the queued-refresh fix, all 20 final browser checks passed again:
`/private/tmp/tappix-guest-motion-final-20261003`. These cover both motion
preferences, both themes, QR, card switching and five viewport sizes with
mocked API data. No real staff visit or reward was created by these tests.
QA web image: `tappixpr20260928-web:guest-motion-20261003`.
Rollback web image: `tappixpr20260928-web:multicard-20261003`.
Only web on QA 19088 was recreated; API, databases and working 8088 were not.
