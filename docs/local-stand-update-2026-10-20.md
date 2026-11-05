# Local Stand Update and Recovery Checks, 2026-10-20

## Scope

Updated only the `tappixpr20260928` API/web behind
`http://localhost:19088`. The separate `:18088` QA environment was not changed.
This is a local deployment, not production rollout or external disaster recovery.
No hosting/storage purchases, paid model calls, commits or pushes were made.

## Backup and Deployment

- Found that the full-backup tool assumed a single-row migration journal with a
  `dirty` column. The existing stand has a legacy applied-version history instead.
  Added regression coverage and support for both formats; dirty migrations still
  fail closed. Restore comparison now normalizes leading zeros in version strings.
- Stopped only the old preview API before the first snapshot, because it did not
  participate in the new coordinated file mutation lock.
- Created a fresh full bundle and verified an isolated PostgreSQL restore before
  migration. All 17 audited table fingerprints matched the stopped source.
- Applied migrations `000053` and `000054` in one transaction.
- Recreated API/web from fresh images, preserving the database, Redis, upload
  volume and existing secret material. Paid application egress remains disabled.
  The private replacement Compose file no longer depends on a missing `/tmp` file.
- API/web are healthy; `/health`, `/welcome`, `/login` return 200.
- Created and verified a second full bundle after migration and fixture cleanup.
  It restores with migration `000054`.

The database contains four soft-deleted file records and no active file records.
Accordingly these stand bundles contain zero active uploads, not four recovered
files. The full-backup integration test separately restored an actual synthetic
upload with exact bytes, including legacy migration metadata. Full backups include
active referenced uploads; they are not a filesystem image of deleted/orphan files.

Private recovery/configuration artifacts are under
`artifacts/local-update-20261020/` (directory 0700, sensitive files 0600, Git-ignored).
The bundles are local and not encrypted at rest by this wrapper. Restic offsite
encryption is prepared but no external repository has been provisioned. These
copies alone do not protect against loss of this computer.

Rollback caution: do not blindly restore the pre-epoch application or drop the
session-epoch columns. Recover onto a compatible patched image and revoke restored
sessions. Backup restoration was verified in disposable containers on this same
machine; restoration on another machine is still outstanding.

## Browser Verification

Used randomly generated, temporary synthetic identities in a separate temporary
company. Existing user passwords were not read or changed.

| Role | Verified |
| --- | --- |
| Owner | Password login, overview and reload |
| Employee | Password login, scanner and reload |
| Administrator | Password plus TOTP MFA, overview and reload |
| Guest | Mobile registration, guest card, QR control and reload |

No page errors were observed. The temporary company, users and guest were removed
by their generated IDs; original company/user/guest counts were preserved.
This does not verify delivery of real guest login emails or Telegram linking.

## Alerts and Tests

- Disposable HTTP service outage/recovery: production probe rules and receiver
  timing, two real Telegram notifications accepted, zero delivery failures.
  Evidence: `artifacts/tappix-alert-drill-2d9ba2f2-8616-410d-a2c0-7923408386b0/result.json`.
- Actual backup wrapper failed on deliberately invalid, disposable configuration.
  Failure metrics reached Prometheus, Alertmanager and the real Telegram receiver.
- Synthetic stale local/offsite timestamps and low-disk metrics each fired and
  recovered. Ten Telegram notifications accepted, zero delivery failures.
  Evidence: `artifacts/tappix-alert-drill-370267a8-c874-4206-be8b-93a322323761/result.json`.
- These messages were labeled `TEST DRILL`. For the backup/disk drill only, holds
  were shortened to 15 seconds in disposable rule copies. Production thresholds
  and recovery conditions are separately checked with promtool. No real disk was
  filled and no customer backup was deliberately corrupted.
- An initial backup/disk drill timed out after a long execution pause. It is
  retained as failed evidence; the subsequent complete drill passed.
- Added a host filesystem sampler, Linux systemd timer and missing/stale/capacity/
  inode rules. See [disk monitoring](runbooks/disk-monitoring.md).
- `npm run test:monitoring` passed, including real exporter, rule and mock
  notification tests. Focused deployment/network/offsite/verifier/readiness
  regression suite: 147 passed, one optional real-restic test skipped.
- Backup archive Go unit tests run successfully inside the backup image build;
  host Go is not installed. Full bundle integration test passed after the legacy
  fix. `git diff --check` passed.

All disposable drill containers/networks were removed. These drills do not install
permanent monitoring, and accepted Telegram delivery is not proof the operator
read the message.

## Remaining External Setup

1. Provision storage in an account independent of the application host. Configure
   the existing encrypted restic workflow; retain repository credentials and
   decryption recovery material separately, with an offline recovery copy.
2. Enable automatic full database/file backups and verify a restore on another
   machine using only the external repository and separately held recovery keys.
3. Install host backup/disk timers and run public availability checks plus backup
   heartbeat monitoring from an independent service. Local monitoring cannot
   report a total loss of its own host.
4. Add actual server/domain/storage renewal dates to an independent calendar or
   provider notification channel. No dates or successful renewals were invented,
   and no independent calendar reminders have been created.
5. Rotate any bot credential previously pasted into chat before production use.
   Rotation was not performed here, and no credential value appears in this report.
