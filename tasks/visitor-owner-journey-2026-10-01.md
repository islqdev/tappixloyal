# Visitor and owner journey

Approved scope: shorten the public page, add a standalone safe demo, simplify
owner overview, clarify saved launch progress, and make delivery failures actionable.

## Boundaries
- Keep price from KZT 9,900 and WhatsApp 77086288609.
- Preserve advanced features behind disclosures; do not remove actual business data.
- Demo is local state only, no API calls, real identifiers, registration or writes.
- Missing analytics is not zero. Channel failures must not block the browser card.
- Launch completion comes from saved state, not opening a page or clicking a step.
- No migrations, real messages, production container updates or credential reads.

## Ownership and checks
- Main: public page ordering/disclosures, demo public access, integration and browser QA.
- Demo worker: isolated /demo, accessible local guest/employee/reward flow and tests.
- Overview worker: KPI priority, advanced details, saved launch steps and tests.
- Access worker: guest Telegram/email recovery guidance and tests.
- Verify unit suite, production web build and focused desktop/mobile browser checks.
- Update only the separate QA web service on port 19088 after checks.

## Implemented and verified
- Public page now shows guest card, cashier, owner overview, starting price and
  WhatsApp; examples, campaign illustration, budget and guides are collapsed.
  Direct hash links and footer links reveal the relevant disclosure.
- `/demo` is explicitly public; other `/demo*` routes are not allowlisted.
  Local 4 -> 5 -> 6 visit flow, non-login QR, reward issue, restart and reload
  reset are tested without API calls, storage writes or cookies.
- Owner overview keeps four real KPIs and cashier/campaign actions first.
  Charts and advanced indicators remain under business details.
- Launch labels distinguish saved, unsaved, active QR and unknown visit evidence.
  Existing company visits do not prove a specific trial: the UI labels this limit.
- Guest channel status can be retried without unlinking or sending messages.
  Mailpit is explicitly test-only; network/provider errors retain entered values.
- Business unit suite: 264 passed. Production Next web build including TypeScript
  passed. Lint has zero errors and five pre-existing navigation warnings.
- Design token and CSS cascade checks passed; diff whitespace check passed.
- Browser QA: 72/78 initially passed across desktop, 320px and 375px. The six
  failures were two ambiguous alert selectors repeated per viewport (Next route
  announcer). Scoped selectors fixed; all 15 guest-recovery cases then passed
  across desktop and four mobile widths. Demo/overview screenshot rerun: 12 passed.
- Browser coverage includes light/dark landing and launch, analytics errors/retry,
  zero-data distinction, keyboard interaction, accessibility, hidden sections,
  no horizontal overflow and mocked channel failures. No real delivery claim.
- Artifacts: `/private/tmp/tappix-journey-qa`,
  `/private/tmp/tappix-journey-visuals`,
  `/private/tmp/tappix-guest-recovery-focused-19088`.
- Only QA web on 19088 was updated. Previous image is preserved as
  `tappixpr20260928-web:before-journey-20261001`. No API rebuild, schema migration,
  production 8088 changes or Git push.

## Open security issue outside this UI change
`customerOTPRequest` in `apps/api/internal/httpapi/whatsapp_otp.go` returns a
different status when Telegram delivery fails for an existing linked customer
than when no linked customer is found. Generic UI wording does not fix API-level
account enumeration or timing differences. Address server response and delivery
processing consistently, with regression coverage, before public launch.
