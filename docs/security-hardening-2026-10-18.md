# Security hardening: 2026-10-18

## Scope and status

Source fixes for four reproduced issues: local port exposure, outbound webhook
SSRF, pre-MFA session reuse, and Poster credentials in errors. This is not a
complete security audit or a production deployment. Application databases,
credentials, and existing application containers were not changed.

## Changes

- Local Compose publishes API, PostgreSQL, Redis, and Mailpit ports on
  `127.0.0.1` only. Container-to-container connectivity is unchanged. This
  does not add Redis authentication or replace a production firewall.
- Report delivery and the integration worker use a shared outbound HTTP client
  with redirects disabled, no environment proxy, bounded timeouts, and a
  DNS-checking dialer. All returned addresses must be public; connections use
  the validated literal IP, preserving the original hostname for TLS.
  Private, loopback, link-local, multicast, reserved/documentation, and IPv6
  transition ranges are rejected. Internal webhook endpoints are unsupported.
- Migration `000053` adds `users.auth_epoch`. Enabling or disabling MFA increments
  it atomically with the MFA change. Session validation checks the password and
  epoch against the database. Login pins the identity snapshot it verified.
  Redis cleanup is supplementary: a missing/broken index or a late refresh
  cannot resurrect an old credential. Changing MFA clears cookies and requires
  a fresh login. Pre-upgrade business/platform sessions also require login;
  guest sessions are not invalidated by this migration.
- Poster errors no longer include request URLs, response contents, or raw
  transport/decoder errors. Safe HTTP status information is retained; timeout
  and cancellation remain detectable with `errors.Is` using context sentinels.
- The supported rollback script rejects target commits predating migration
  `000053`, before network or container actions. Old validators must not be
  restored: they could accept an unindexed pre-upgrade session. The migration
  and epoch-aware API must be released together.

## Verification

- RED tests reproduced old session access after MFA enablement and a report
  redirect reaching a private address. Poster transport/provider/body-read
  errors exposed a synthetic credential before the fix.
- Final full Go run with disposable migrated PostgreSQL and Redis: 565 passed,
  zero failed, one skipped (`TestSummaryPerformance`, opt-in performance suite).
  Counts include subtests. Tenant isolation, concurrent loyalty operations,
  database-role guards, email, wallet, and Poster worker tests were enabled.
- Additional focused security run covers generic network errors, timeouts,
  cancellation, mixed DNS answers, rebinding, IP pinning, Redis cleanup failure,
  pre-epoch formats, stale refresh/login snapshots, and fresh password/TOTP login.
- Frontend: 347 unit tests passed; lint and production build passed.
- Browser MFA-enrollment contract: desktop and widths 320/375/390/430 passed.
  Synthetic API responses are used only for this browser contract; backend
  authorization is tested separately against real disposable databases.
- Deployment security: 176 passed, one platform-dependent skip. After adding
  rollback protection, all 95 release-script tests passed. Local network-binding
  regression passed. `npm audit --audit-level=high`: zero vulnerabilities.
- Fresh-context review found the rollback issue; it was addressed and rechecked.
  No full browser suite, load test, live provider test, or Internet port scan was
  performed. Go race detection was not run in this local Alpine test image.

## Applying safely

1. Take and verify a database backup. Apply migration `000053` before starting
   the new API. Do not leave old and new API replicas serving authentication
   together during the cutover; older replicas ignore the epoch.
2. Deploy the API and frontend together. Expect owners, employees, and platform
   admins to log in again. Verify password + TOTP login and session revocation.
3. Recreate affected local Compose services in a maintenance window to activate
   loopback bindings. Editing YAML does not change running containers. Preserve
   PostgreSQL volumes; account for Redis sessions/queues and temporary Mailpit
   messages before recreating those services. Do not use `down -v` on the app.
4. Check actual port publications and proxy health after recreation. Production
   must use its production Compose/network policy, not local development defaults.
5. Review pre-existing Poster error records and logs separately. This patch
   prevents new leakage but does not erase historical records or rotate keys.
   Rotate any credential confirmed exposed outside its intended secret store.
6. Roll back only to an epoch-aware patched release. Do not reverse `000053` or
   manually deploy pre-epoch authentication code; the rollback guard cannot
   protect operations that bypass the release scripts.
