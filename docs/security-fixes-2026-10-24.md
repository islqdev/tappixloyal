# Security fixes, 2026-10-24

Scope: the six findings selected from [the audit](ai-detectives-2026-10-24.md).
Existing unrelated work was preserved. No production host, paid external model,
commit, push, or customer-data cleanup was involved.

## Changes

1. Bootstrap passes connection/admin credentials through environment variables
   and psql `\getenv`, never command arguments. It disables shell tracing,
   suppresses credential-bearing child output, uses SQL literal quoting, ignores
   psql startup files, and preserves production/TLS/password validation.
   Local root/Docker administrators remain trusted; this does not make secrets
   inaccessible to a privileged host administrator.
2. Legacy restore requires the original SHA-256 sidecar, snapshots both inputs
   privately, verifies the checksum and finishes gzip decompression before any
   database command. Trusted full `pg_dump --clean` SQL is applied in one psql
   transaction with stop-on-error. Failure removes plaintext staging and returns
   nonzero. Custom SQL controlling transactions and `pg_dump --create` are not
   supported inputs. Updated the restore instructions in TEAM_ONBOARDING.
3. Business, platform and guest logout require a successful response explicitly
   confirming revocation. Network/HTTP/invalid-response failures show retry;
   duplicate requests are blocked. A 15-second deadline covers both the request
   and response body. Guest logout cancels stale wallet refreshes.
4. Report names reject control characters. The mail sender also validates
   persisted subjects, addresses and attachment headers, encodes Unicode subject
   text, and uses structured MIME formatting and a generated multipart boundary.
5. Reset credentials are bound to the password/MFA epoch at preparation. Redemption
   locks the user row, checks that version, updates the password, revokes sessions
   and commits. Other outstanding links then fail, including concurrent resets.
   Mail retries cannot rebind a previously delivered link to a new version.
6. Rule updates validate that their definition belongs to the same company and
   is not deleted; the mutation repeats this condition. Listing also scopes the
   joined definition by company, hiding historic invalid associations without
   changing stored data. Legitimate updates and existing defaults are preserved.

The fresh dependency audit also flagged Zod, used transitively by ESLint tooling.
Pinned Zod 4.6.7; only its lockfile package entry changed relative to this turn's
baseline. Clean install and audit passed. Advisory checked on 2026-10-24:
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).

## Verification

- Go race suite with disposable PostgreSQL/Redis: 275 top-level tests passed,
  1121 passing results including subtests; only the existing opt-in
  `TestSummaryPerformance` was skipped. Temporary resources were removed.
- The new reset tests failed before the fix and passed afterwards. Checks include
  two independent links, concurrent reset, credential/MFA changes, legacy records,
  worker restart and delivery retry. Existing failure/rollback/session tests pass.
- Real local SMTP fixture verifies rejection of header injection and valid Unicode
  messages. Disposable tenant fixtures verify rejected rule updates preserve data
  and historic cross-tenant joins do not expose names or IDs.
- Frontend: all 378 tests pass. A test-double TypeScript error found by the first
  build was fixed; its 31-test API suite and the final Docker build then passed.
  Full ESLint, six lint-compatibility tests and eleven architecture tests pass.
- Both API and web Docker images built successfully; npm audit reports zero known
  vulnerabilities. The changed tracked diff and all 25 non-ignored untracked
  files passed redacted Gitleaks scans; this is not a full-history rescan.
- Bootstrap/restore: 19 focused tests passed, including real PostgreSQL rollback
  after SQL failure and an actual pg_dump round trip. CI now installs PostgreSQL
  and enables these isolated-cluster tests rather than silently skipping them.
- The complete local deployment-security suite passed all 214 tests with zero
  skips, using the PostgreSQL binaries and local restic test executable. Remote
  GitHub Actions was not run in this turn. Final `git diff --check` passed.

## Local Rollout

A fresh full database/files bundle was made and restored into a separate database
before updating `http://localhost:19088`. This source currently has zero active
uploads, so this backup does not demonstrate recovery of real customer attachments.
The prior full-backup fixture test covers synthetic file recovery.

API and web are healthy with the new images. Database, Redis, uploads and existing
keys were retained. No migration was required; `auth_epoch` already exists.
Previous image/config references are retained locally for controlled recovery.
Private backup/deployment artifacts are Git-ignored under
`artifacts/security-fixes-20261024/`.

Chrome verification: owner login and dashboard worked. With DevTools network
offline, logout kept the page and showed an error plus retry. After returning
online, retry reached login; directly opening `/customers` required login again.
Network simulation was disabled and DevTools closed. Console warnings from the
installed wallet extension are unrelated; the offline request error was expected.
Admin/guest failure and timeout cases were covered by component/API tests.

## Deployment Conditions And Remaining Scope

- Deploy the API and password-reset worker together. They are one process on the
  local stand. Do not run old and new worker/handler versions concurrently: the
  credential format changed. Previously issued unversioned links deliberately
  expire and require a fresh reset request. Rolling back to the old handler is
  not format-compatible and would also reintroduce the security defect.
- External encrypted storage and off-host restore remain unconfigured; the new
  verified backup is local. A test of local restic is not evidence of offsite backup.
- The separate partner-bonus approval and pending guest proof/relink findings
  from the audit were outside these six requested fixes and remain open.
- These checks close the described paths; they do not certify the absence of
  every possible vulnerability or complete production readiness.

Reference behavior: [OWASP password recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html),
[PostgreSQL row locking](https://www.postgresql.org/docs/current/explicit-locking.html),
[psql single-transaction limitations](https://www.postgresql.org/docs/17/app-psql.html).
