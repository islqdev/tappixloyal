# UI and Data QA Improvements

Date: 2026-09-30. Scope: the five requested Overview, loyalty-editor,
visual-regression and demonstration-business improvements. Implementation was
split between four workers, with a separate read-only reviewer and parent-run
integration checks. This is not a public-release certification.

## Changes

1. Overview SQL now explicitly types both timestamp parameters in the daily
   series. KPI, series and related reads share one read-only repeatable-read
   snapshot. Query, scan and row errors return an error, not a successful empty
   graph. The frontend distinguishes missing/inconsistent data from real zero
   visits. Calendar-day labels retain the backend day in both Almaty and Los
   Angeles; backend period/timezone semantics were not redesigned.
2. PostgreSQL regression tests compare visit totals with daily sums across
   periods, branch filters, reversed visits, boundaries and concurrent writes.
   Failure cases cover query/scan/iteration errors. Browser tests check both
   mocked error/zero states and real API data across filters.
3. The mobile program editor has keyboard-accessible Settings/Preview tabs and
   collapsed advanced settings. Existing drafts, uploads, logo/photo, modes,
   rewards and publication remain available. Dialog focus returns safely after
   resizing; the loyalty heading has a separate row at widths up to 380px so it
   cannot overlap the theme control. Desktop editing remains two-column.
4. A separate Docker-based visual comparison workflow uses pinned Linux x64,
   Playwright, Chromium and fixtures, with zero pixel tolerance and no automatic
   baseline acceptance in CI. See [visual-regression.md](visual-regression.md)
   for the baseline policy and verification record.
5. An opt-in demo seed creates a fictional coffee shop in isolated QA only.
   It includes 12 guests, 48 visits, 960 ledger-backed points and seven rewards.
   Private random credentials, approved local Docker endpoint, tenant guards
   and repeat-run preservation are documented in
   [demo-showcase.md](demo-showcase.md). No real contacts or sends are seeded.

## Verification

- Frontend unit tests: 187 passed across 24 files.
- Final functional Playwright run: 151 passed, 4 skipped, 6.8 minutes; desktop
  and mobile 320/375/390/430px. The four skips are the existing mobile duplicates
  of the email/staff scenario, which passed on desktop. No tests were disabled
  to obtain this result.
- The browser suite includes all-business-page Axe checks, two themes, keyboard
  and resize focus, photo/logo preservation, publication, real Overview sums,
  calendar labels in two timezones, API errors, retries and no-data states.
- Go `go test -race -count=1 ./...`: passed using the isolated QA PostgreSQL and
  Redis, plus a separate disposable email-test database.
- Existing API integration script: passed, including deterministic analytics
  totals and branch comparisons. Test emails were accepted by Mailpit only.
- Demo seed guard tests: 13 passed. A final seed rerun preserved fingerprints
  across 79 tables. HTTP checks verified tenant identity and owner access.
- Additional real-browser demo walkthrough: owner login, Overview, customers,
  loyalty, analytics and mobile guest entry passed with zero page errors.
- API and web production Docker builds: passed. Final QA web includes the
  calendar-label and 320px header fixes.
- ESLint: zero errors, five pre-existing navigation warnings. Design tokens,
  CSS cascade guard and `git diff --check`: passed; no new cascade debt.
- A new dependency audit finding was removed through npm's targeted
  `brace-expansion` update to 1.1.21/5.0.12. No framework upgrade was included.
  Final `npm audit --audit-level=high`: zero reported vulnerabilities.

- Visual regression: 28 baselines, two strict 28/28 clean passes and 12/12
  repeated loyalty comparisons in pinned Linux x64 Chromium. Disabling partial
  raster removed nondeterministic corner pixels without changing CSS or
  comparison tolerances. An intentional CSS change failed with 3,399 differing
  pixels; a missing baseline failed without creating one. Temporary controls
  were removed. The CI guard also rejects baseline updates.

## Local Review

- Business login: http://localhost:19088/login
- Guest entry: http://localhost:19088/join/demo-teply-dvor
- Owner email: `owner@teply-dvor.example.invalid`
- Private generated password: `/private/tmp/tappix-showcase-credentials.json`
  (mode 0600, outside Git). Do not paste the password into reports.
- Demo walkthrough screenshots: `/private/tmp/tappix-showcase-review/`.
- Functional screenshots: `shots/` in the release worktree; comparison images:
  `tests/visual/baselines/`.

These localhost links work on this Mac. No public tunnel or production launch
was created by this task.

## Isolation and Rollback

Work was tested in `/private/tmp/tappix-release-20260930`, based on `ede66b7`.
Only task files are copied back into the original Tappix working directory after
checking for concurrent edits. Existing staged/unstaged work is preserved.
No GitHub push was performed.

Only Compose project `tappixpr20260928` was updated: web 19088, API 19080 and
Mailpit 19025. Main 8088 and the older QA 18088 stack were not updated. No schema
migrations were added or applied. Before demo creation, the QA database backup
`/private/tmp/tappix-ui-qa-backup/tappix-20260930T154011Z.sql.gz` was checksum/gzip
verified and restored into a temporary database for validation.

The previous QA images remain tagged:

- `tappixpr20260928-api:before-ui-qa-20260930`
- `tappixpr20260928-web:before-ui-qa-20260930`

Reverting application images does not require reverting the database schema.
Do not automatically restore the whole backup: later QA records must first be
accounted for. The isolated fictional tenant can remain when reverting the UI.

## Limits

The visual suite uses synthetic API fixtures; real API correctness is checked
separately. Existing historical CSS debt remains. Screenshot coverage is not
every possible UI state. Baseline inspection found a low-contrast Cancel label
in the dark new-customer dialog. The subsequent
[launch polish](launch-polish-2026-09-30.md) fixes it and adds opened-dialog
coverage. Route-level Axe checks alone do not cover every dialog state.
Real Telegram delivery, external SMTP, physical NFC/QR
hardware and production deployment were not tested by this task. Demo data is
fictional and must not be presented as real customer outcomes.
