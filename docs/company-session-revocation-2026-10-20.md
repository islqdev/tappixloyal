# Durable company session revocation

Migration 54 adds `companies.auth_epoch` and a database trigger. Transition to a
non-active status, or soft deletion, increments the epoch in the same transaction
as the status change. An audit failure rolls that transaction back. Reactivation,
undelete or an attempted epoch decrease cannot reset it. Existing inactive companies
start at epoch 1, invalidating pre-migration support sessions for those companies.

New owner/staff/guest sessions pin company epochs in server-side Redis state, not
client-controlled JWT claims. Every access validation and refresh compares the
selected company's epoch and active status. Legacy company sessions missing this
field require a new login once after rollout. Redis deletion is not required for
durability; expired credentials may remain stored until their normal TTL.

Verified guest wallets pin all currently linked active companies at login. A
blocked then reactivated company's card stays unavailable to that old wallet
session; its other active cards remain available. Newly linked cards require a
fresh verified login. Channel unlink/relink protection remains independent.
Support sessions pin the target company epoch and retain the platform parent
session checks. Blocking one company does not revoke unrelated global users or
platform administrator sessions.

In-flight operations already authorized are not retroactively cancelled. The new
epoch is enforced on subsequent authentication checks. Migration and API rollout
must be coordinated; old API images do not enforce it. The rollback guard refuses
releases predating migration 54. Do not apply the down migration during rollback;
use a compatible patched release. Existing application data and local running
stacks were not migrated as part of preparing this code.

Regression evidence: block/archive -> reject access and refresh -> reactivate ->
still reject old owner/staff/guest/support credentials; reject old cross-company
wallet selection; preserve unrelated company access; accept fresh login; roll back
a failed block without revocation; refuse revival through undelete/epoch reset.

Verification in this follow-up: full Go suite with isolated PostgreSQL/Redis,
625 passing tests/subtests, with only opt-in `TestSummaryPerformance` skipped.
The final backup helper's five focused unit tests and `go vet ./...` passed.
Deployment/backup/status/verifier Node suite: 144 passed, one opt-in real-restic
test skipped. A separate real Docker full-bundle restore passed with exact hashes
for 17 critical database tables and the synthetic upload. Migration 54 down/up
was exercised inside a rolled-back disposable transaction, not on app data.
No real external upload, race-detector run or production deployment is claimed.
