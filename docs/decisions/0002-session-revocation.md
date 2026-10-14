# ADR 0002: Revocable auth sessions

Date: 2026-09-30. Status: implemented and verified locally;
production rollout requires the operational conditions below. No SQL migration.

## Decision

Every new access JWT carries a stable `sid`. Redis `authsession:<sid>` stores the
subject, tenant, audience-derived role, current refresh hash and (for users) a
SHA-256 fingerprint of the stored password hash. The fingerprint is server-side
only. `sessions:<subject>` indexes stable IDs, and `sessionmeta:<sid>` supports
the existing session list/delete API. Existing cookie names, paths, CSRF rules
and the 30-day user / 90-day customer refresh lifetime remain unchanged.

Authentication requires a live session and rechecks PostgreSQL on every request:
active/nondeleted user; active/nondeleted company and active membership in the
selected workspace; or a nondeleted customer belonging to that company.
Membership owner/admin maps to company_owner; manager/staff maps to employee.
Platform access additionally requires the current super_admin role. Support JWTs
inherit the parent platform sid and still require an active support-session row
and active target company. Support never substitutes a company membership.

## Concurrency and failure ordering

- Refresh reads its record for identity validation, then a Lua compare-and-swap
  checks the exact old record and live session, creates the replacement and
  removes the old refresh in one atomic operation. Twenty callers get one
  success. Current membership determines the new role. A failed validation or
  Redis operation produces no successful authentication response.
- Logout and delete-session atomically remove the session, current refresh and
  index entry. Rotation keeps the same sid. A refresh that read before revocation
  cannot publish after it. If refresh publishes first, logout removes its
  successor. Expiring `authlogout:<refresh-hash>` aliases allow logout using a
  credential that has just rotated; aliases can only revoke, never authenticate.
  Aliases retain only subject/sid, expire within 15 minutes, and are created only
  for consumed refresh credentials to bound storage growth. Later logout uses
  the current refresh credential or an unexpired access token.
- Workspace switching uses the authenticated parent sid as a publication guard
  and inherits its password fingerprint. Revoking the parent before publication
  prevents the new session. If publication happens first, reset's subject-wide
  revocation includes it; logout of a single session leaves other already-created
  sessions active, as does delete-session.
- Password login pins the fingerprint of the password actually verified. A
  password reset between verification and issuance cannot yield usable access or
  refresh with the new password's version. Every later use checks the version.
- Reset validates the password (8..72 bytes) and hashes it before atomic GETDEL.
  It updates an active user's password in a DB transaction, atomically revokes
  all indexed Redis sessions, then commits PostgreSQL. Redis failure rolls back
  the password update; a consumed reset link is never restored. DB/commit failure
  may leave sessions revoked and requires a fresh link. Password fingerprints
  deny sessions created with old credentials while the DB transaction commits.
  Password reset does not disable or bypass MFA.
- Requests already past authentication may finish. This change does not serialize
  every business transaction with logout. New authentication after successful
  revocation is denied immediately.

Redis errors on session validation, refresh, revocation and auth/customer rate
limiting return 503. Rate counter increment and expiry are one Lua operation;
limits are not relaxed. Missing/revoked sessions return 401. Reset's public
forgot-password response remains identical for known and unknown addresses.

## Legacy and audiences

Access JWTs without sid are rejected immediately, including old support JWTs.
Legacy Redis refresh records are also rejected: without a pinned password
fingerprint, upgrading them could restore access after a password change through
the employee-management API. All legacy sessions require a one-time login,
including customer sessions. There is no acceptance window or automatic upgrade.
A rolling deployment with
old API instances is unsafe because they continue accepting those tokens: switch
all API instances together. Rolling back reintroduces the old security flaws.

Guest records stay customer identities, including email/OTP/Telegram-issued
sessions; they are never looked up as employees. Cookie selection and response
formats stay audience-specific. Guest access cannot reach business routes,
business access cannot reach customer/platform routes, and support access remains
subject to existing permission checks. No shared route registration changes.

## Redis durability and operations

The deployment uses a single Redis primary; these scripts are not Redis Cluster
compatible. Missing state fails closed. An empty Redis restart logs everybody out.
Acknowledged logout durability depends on Redis persistence and failover settings.
The development compose configuration is not evidence of production durability.
Before release, operators must verify durable persistence and an explicit
no-stale-auth-state restore/failover procedure. A restored stale snapshot can
resurrect logout-only sessions; do not serve it with the old JWT key. Rotate the
JWT signing secret and clear auth/refresh state before serving restored Redis.
PostgreSQL password fingerprints additionally reject pre-reset sessions even if
Redis restores old state. No production configuration was changed by this work.

Publication and revocation use Redis atomic script execution, and reset consumes
its link with [GETDEL](https://redis.io/docs/latest/commands/getdel/).
See [Redis scripting](https://redis.io/docs/latest/develop/programmability/eval-intro/).

## Verification

Passed on Go 1.26.8 in Docker using `tappixpr20260928` services:

```text
go test ./... -count=1
go test -race ./... -count=1
```

The final race run enabled `TEST_DATABASE_URL`, `TEST_REDIS_ADDR`,
`OTP_TEST_REDIS`, and a separate empty `EMAIL_TEST_DATABASE_URL`. Auth tests create
and remove isolated schemas; the email test constructs its own minimal tables.
The race image adds gcc/musl-dev to golang:1.26.8-alpine. No race warnings.

Regression evidence: before the fix, 17/20 concurrent resets succeeded, revoked
access still authenticated, stale owner/disabled-user access succeeded and Redis
outage bypassed auth limiting. Final coverage includes 20 concurrent refresh/reset
callers (refresh uses a deterministic read barrier), logout after rotation,
delete-session even with a missing index, stale parent issuance, credential-version
races, employee password changes, legacy rejection, membership and user status,
guest tenant/audience isolation, support parent revocation/expiry, SQL failure,
and Redis failure after the SQL update proving rollback and reset-token burn.

Email-issued guest sessions authenticate, refresh and revoke through the new
session checks. Existing Telegram/OTP, cookie and CSRF tests also ran. Loopback
SMTP tests require AUTH for reset/invites, reject missing STARTTLS when configured,
verify deadlines, preserve generic reset responses and remove terminally failed
delivery credentials. Actual provider delivery and successful production TLS
negotiation remain deployment checks. The queued reset-mail decision below
replaces synchronous delivery and its account-dependent request latency.

No real messages, production accounts, schema migrations, shared route edits or
Git history changes. An earlier full race run caught an unrelated evolving
analytics assertion; the final Go 1.26.8 full race run passed after the owner's
changes. No analytics test was skipped or weakened by this work.

### Verification after module upgrades

Reran `go test -race ./... -count=1` on Go 1.26.8 linux/arm64 with
`x/crypto v0.56.0`, `x/sync v0.22.0`, `x/text v0.41.0` and the Go 1.26.0 module
minimum. All packages passed; all four integration environment variables were
enabled and the email database was newly created, then removed. No auth fixes
were necessary. Sources were mounted read-only with `GOTOOLCHAIN=local` and
`GOFLAGS=-mod=readonly`; application containers were not changed.

Using CI-pinned govulncheck v1.8.0 on the same toolchain:

- `-scan=symbol ./...`: exit 0; zero reachable vulnerabilities and zero findings
  in imported packages, with one module-only advisory.
- `-scan=module -show=verbose`, run from `cmd/server` because the module root has
  no Go files: scanner exit 3 (go run exits 1). It scanned all 12 selected modules
  and Go 1.26.8; the sole finding is
  [GO-2026-5932](https://pkg.go.dev/vuln/GO-2026-5932) in `x/crypto`'s unmaintained
  OpenPGP packages, with no known fixed version. None of those packages are
  imported or reachable by the source scan. Module-only scanning is therefore
  not clean, even though source reachability scanning is clean.

## Queued password recovery

The HTTP forgot-password handler now validates and normalizes one plain email
address (lowercase, trimmed, at most 254 bytes), creates a random reset token,
encrypts a fixed-size 2,048-byte payload with the existing AES-GCM helper under a
password-reset-specific key domain, and performs one atomic Redis admission.
Known and unknown addresses take this exact same path: there is no database
lookup, SMTP call, per-account deduplication, or per-request goroutine. Existing
auth rate limiting remains in force. A successful Redis admission returns the
existing HTTP 200 `{accepted:true}` response. Invalid syntax returns 422;
unavailable or full queue returns the same generic 503 for every valid address.
This removes account/SMTP-dependent work from the HTTP response path; it does
not claim identical wall-clock timings across machines or network conditions.

`password-reset-mail:v1:due` and `:expires` are sorted sets; `:job:<token-hash>`
contains encrypted email/token payload, creation time, attempt count, prepared
flag and lease nonce. The token hash is the opaque job ID; raw tokens and email
addresses do not appear in keys or logs. Ciphertext is fixed-size (2,076 bytes),
including space for worst-case JSON escaping of an otherwise valid address.
Encryption derives from the existing integration encryption configuration with
a separate domain. A key change makes old jobs unreadable; they are discarded
without delivery, so preserve the key through a rollout or expect new requests.

Queue state is bounded to 1,000 jobs, including leased/retrying jobs. Admission
and claiming reap expired entries atomically. Payload hashes expire after ten
minutes from enqueue; index keys also expire after inactivity. Workers never
extend the job deadline. Every API process runs one sequential worker, started
and stopped with the server context. Replicas coordinate through Redis leases.
Redis time determines leases, expiry, and backoff, avoiding application-clock
skew. No SQL schema change or generic worker framework was added.

A claim has a random nonce and 60-second lease. Database lookup and the common
SMTP transport run under a 15-second attempt context (SMTP also has its existing
10-second timeout). Redis completion has a separate two-second bound. Failed
attempts retry after 30 seconds then 120 seconds, at most three claims including
claims abandoned by a crashed process. The worker polls when idle; cancellation
stops the loop and main waits within its existing eight-second shutdown budget.
Cancellation does not immediately interrupt an established SMTP socket: a hung
peer is bounded by the transport's ten-second deadline. Main may therefore exit
before that attempt returns; shutdown does not promise to drain pending mail.
If interrupted before acknowledgement, the next process reclaims the expired
lease. Token preparation, acknowledgement and retries check the current lease;
a stale worker cannot mutate a replacement claim. External SMTP delivery cannot
be fenced transactionally, so delivery is at-least-once, never exactly-once.

Only the worker queries an active, nondeleted user. Unknown/disabled/deleted
accounts are discarded without issuing credentials or calling SMTP. The same
encrypted token survives retries; its reset credential expires **30 minutes
after enqueue**, not 30 minutes after each attempt. The queue's **ten-minute**
retention is separate. Russian mail copy states "не более 30 минут". On an
ambiguous SMTP failure, a retry may deliver the same link again. An accepted
SMTP message followed by a process crash before acknowledgement can also produce
duplicates. A persisted `prepared` flag prevents recreating an already consumed
or expired reset credential during recovery. Exhausted/discarded jobs and expiry
reaping remove their credential, which can invalidate a link delivered just before
an unacknowledged failure. Successful acknowledgement removes queue state but
leaves the link usable until consumption or its original expiry. If all queue
state expires while no workers or requests run, the credential's own 30-minute
TTL remains the upper bound.

Acknowledged queue durability requires the same Redis persistence/failover
discipline as session revocation, plus a no-eviction policy for queue state.
API-process restart recovery is implemented; Redis persistence was not changed
or certified by local tests. A volatile Redis restart or stale restore can lose
accepted mail jobs; an older snapshot could also restore a consumed reset token.
Recovery procedures must clear reset/queue state alongside session state before
serving a stale restore. No provider credentials were configured and no real
deliveries or changes to main/QA services were performed in this work.

### Queue regression evidence

Before implementation, the new regression tests failed because the HTTP handler
contacted a deliberately stalled loopback SMTP server and touched an unavailable
account store. Both pass with queue-only admission. Targeted Go 1.26.8 race tests
also pass for fixed-size encryption and key separation, normalization, identical
known/unknown admission and failure responses, capacity, TTL reclamation, current
account status, bounded retries/backoff, unchanged token/deadline across retries,
lease recovery and fencing, duplicate SMTP acceptance, consumed-token protection,
tampered/expired jobs, database recovery, worker startup/cancellation, SMTP AUTH,
required-TLS rejection and deadline handling. Queue tests use Redis DB 15 in the
isolated `tappixpr20260928` project, with only local fake/loopback senders.

Reviewer-requested regressions also pass under `-race`: 20 simultaneously started
workers contend for one job while the winning sender is held in flight; the other
19 cannot claim it, and exactly one send and acknowledgement complete. A real
loopback SMTP peer that never sends its greeting proves bounded shutdown after
plain context cancellation (no parent deadline), preservation of the abandoned
claim, and restart recovery using the original credential after lease expiry.
This test observes the existing ten-second transport timeout, not instantaneous
socket cancellation or an eight-second worker-drain guarantee.

Final full `go test -race ./... -count=1` passed on Go 1.26.8 after the queue
changes, with all four integration variables enabled and a fresh separate email
database. No race warnings or skipped auth regressions. A further red/green test
proved that a valid address containing JSON-escaped characters previously hit
the payload bound (503); padding now covers the maximum sanitized address size.
`git diff --check` passed. Disposable queue/email fixtures were cleaned up;
application services, Git state, dependency files and external providers were
not modified by the queue work.
