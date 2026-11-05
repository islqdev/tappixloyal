# Security follow-up fixes - 2026-10-18

Scope: four findings from the isolated follow-up audit. These are source changes, not evidence of a production deployment. Existing business records and secrets were not modified.

## Changes

1. Wheel eligibility and prize writes now share a transaction and a customer row lock. Eligibility query failures stop the request. Even zero-point prizes consume the weekly attempt under the same lock. The returned balance is the actual balance for zero-point prizes as well.
2. Employee creation checks that the branch belongs to the company and is not deleted, holding a shared row lock until commit. Invalid UUIDs are rejected. Employee listing no longer exposes foreign/deleted branch details through legacy inconsistent associations. No existing associations are silently deleted or rewritten.
3. Customer CSV exports encode formula-like text with a tab prefix inside a quoted CSV field, including ASCII/full-width operators and leading whitespace/control/format characters. Phone digits and their leading plus are preserved; numeric visit/point columns remain numeric. Names are not altered in the database.
4. Guest registration locks an active, non-deleted company and active device before any writes. Rejected registration does not increment device counters, create a customer, or issue cookies. Company status updates cannot race past that transactional check. Guest session issuance additionally rechecks company/customer status before publishing to Redis. Existing access-session validation remains in place.

The registration transaction can legitimately finish before a concurrent company block. Blocking subsequently invalidates access; database and Redis operations are not one distributed transaction. The production draft-document registration gate remains unchanged.

## Verification

- New regression tests: `wheel_security_test.go`, `employee_security_test.go`, `crm_export_security_test.go`, `registration_security_test.go`.
- Red/green evidence captured locally under `/tmp/tappix-fixes-*.log`.
- Wheel reproduction failed before the fix with two HTTP 200 responses. After the fix it requires one 200 and one 409, one persisted spin, and balance/ledger consistency. Eligibility returns after the seven-day window.
- Branch tests cover foreign, deleted, missing and malformed branch IDs, valid and absent branches, no persisted user/membership on rejection, and legacy-list disclosure. Inverting the ownership predicate was caught by the foreign-branch test; the predicate was restored and tests rerun.
- CSV tests cover formula prefixes, full-width variants, BOM/whitespace, quotes, commas, newlines and ordinary text. Export bytes and decoded fields are checked; no desktop Excel/LibreOffice automation was performed.
- Registration tests cover blocked, archived, deleted and active companies, inactive QR devices, a concurrent company block, successful active-card access, and blocked-company token issuance.
- Full API suite: `go test -json -count=1 -timeout=240s ./...` with disposable PostgreSQL/Redis and all integration fixture variables enabled: **598 tests/subtests passed, no failures**. Only the opt-in `TestSummaryPerformance` benchmark was skipped. Go's race detector and browser suite were not run in this follow-up.
- Existing tenant isolation, email recovery, guest wallet and MFA tests were included in the full run.
- No new dependencies or migrations were added by these four fixes.

## Deployment and remaining checks

Build and deploy the corrected API before considering these runtime issues closed. This document does not supersede the earlier MFA epoch migration and rollout requirements in `security-hardening-2026-10-18.md`.

Before rollout, inspect legacy employee/branch mismatches with a read-only query and review each association; do not auto-delete employees:

```sql
SELECT u.id AS user_id, u.company_id, u.branch_id, b.company_id AS branch_company_id
FROM users u
JOIN branches b ON b.id = u.branch_id
WHERE u.company_id IS DISTINCT FROM b.company_id;
```

CSV is intended for spreadsheet viewing. A protected cell contains an extra tab in its raw data; machine importers must account for that intentionally, not strip protection before opening it in a spreadsheet. Spreadsheet behavior after re-importing or editing differs by product; no universal CSV guarantee is claimed. Explicitly typed XLSX is a future option if broader export compatibility is required.

Primary implementation references, checked 2026-10-18: [PostgreSQL row locks](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS) and [OWASP CSV injection](https://community.owasp.org/attacks/CSV_Injection).
