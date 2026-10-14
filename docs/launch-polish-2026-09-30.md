# Launch polish, 2026-09-30

## Scope

Changes are developed in the isolated release worktree and deployed only to
the `tappixpr20260928` QA web service at `http://localhost:19088`.
Production port 8088, database schemas and subscription entitlements are unchanged.

- Marketing and billing no longer advertise 100 branches, 50,000 customers or
  200 QR/NFC points as a ready-to-run Business deployment. Network onboarding
  requires agreement and a load check. Start and Pro retain their existing
  catalog limits; record limits are not concurrent-user capacity guarantees.
- Monthly prices stay 9,990 / 14,990 / 24,990 KZT. Existing subscription amounts
  remain distinct from catalog prices. A fixed annual-discount claim is removed.
- Guest cards prioritize progress/balance, a real available or upcoming reward,
  and the cashier QR. Generic legacy milestones are not presented as earned
  rewards. Photo, logo, program modes, history and optional access methods remain.
- Owner setup has four stages: program, appearance, registration QR and trial
  visit. Existing settings are loaded before editing, drafts are tenant-scoped,
  QR links come from the API, and merely opening a QR does not confirm a visit.
- Dialog fixes cover Cancel/close text, dark surfaces and accessible form
  containers. Audit confirmation uses the existing shared focus trap.

The presentation already proposes a single-location pilot. Its talk track now
explicitly avoids promises about untested network size and concurrent load.
No new redesign, automatic delivery claim or unlimited plan was introduced.

## Verification

- Unit tests: 218 passed.
- Production frontend build: passed in the isolated QA image.
- ESLint: no errors, five pre-existing navigation warnings.
- Design tokens and CSS cascade guards: passed without lowering thresholds.
- Strict visual comparisons: 28 passed, zero tolerance. Six intentional dialog
  changes were visually reviewed before their reference images were updated.
- Guest-card hierarchy: 40 passed across four program modes, both themes and
  desktop/320/375/390/430 viewports.
- Final dialog accessibility run: 110 passed across 11 dialogs, both themes and
  the same five viewports, including Cancel hover/focus and focus restoration.
- Owner onboarding: 12 targeted cases passed; 24 Axe audits covered all four
  stages in both themes at desktop/320/375.
- Existing product journeys: 15 passed. Email/staff journeys: six passed,
  four existing mobile skips; the complete email restoration flow runs on desktop
  against Mailpit, while mobile registration/scanner have separate coverage.

The initial full 325-case browser run had 318 passes, four existing skips and
three contrast failures: two 320px stamp-card tab bars and the light search
dialog's Esc label at 430px. The opaque guest tab bar fixed the first two.
The 175-case affected rerun had 170 passes, four skips and the remaining Esc
failure, because a later rule in apple-core.css overrode the first attempted fix.
Changing that original rule fixed the cause; all 110 dialog cases then passed.
The full 325-case suite was not rerun after these final scoped CSS fixes.

Local JSON reports: /private/tmp/tappix-launch-polish-e2e.json,
/private/tmp/tappix-launch-polish-final-affected.json and
/private/tmp/tappix-launch-polish-final-dialogs.json.

Dialog inventory: new customer, shared confirmation, program preview and
publication, section search, report schedule, approval/rejection, risk decision,
referral example and cashier QR. Mobile program preview normally uses an inline
tab; its modal resize case is covered separately from that direct mobile flow.
New browser tests mock APIs explicitly and reject unexpected writes. Existing
end-to-end flows use the disposable seeded QA API, not production.

For local browser runs set `E2E_BASE_URL` to an isolated QA origin. New tests
reject local port 8088. CI explicitly uses its own disposable stack on 8088.
Visual comparisons remain zero-tolerance, with no new masks or retries.

## Rollback and limits

The previous QA web image is retained as
`tappixpr20260928-web:before-launch-polish-20260930`. Rolling back this UI does
not require a database restore or migration. No GitHub push is part of this task.

The trial step opens the real guest/scanner flows but does not automatically
observe a completed visit. Check its saved history in the business panel.
Real Telegram/SMTP delivery, physical NFC scanning, production infrastructure
and large-network throughput are not established by these UI tests.

Preview: `/welcome`, `/subscription`, `/onboarding`, `/customer`; the fictional
showcase registration is `/join/demo-teply-dvor` on the QA origin above.
