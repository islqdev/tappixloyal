# Coordinated database and upload backups

Status 2026-11-05: code prepared and tested on disposable local resources. No
external repository, production machine, paid service or timer has been enabled.
This is not evidence that client data already has off-host protection.

For unpaid hosting, domain loss, independent recovery access and renewal checks,
see [lost-server-or-domain.md](lost-server-or-domain.md).

## Contents and consistency

`BACKUP_SCOPE=full` produces a private `.tar` with `database.dump`,
`uploads/<storage_name>` and `manifest.json`, plus a whole-archive SHA-256 sidecar.
Only active uploads referenced by `files` are included. Deleted/orphan files,
Redis, configuration, credentials and encryption keys are deliberately excluded.
Keep recovery keys in a separately protected recoverable store. Encrypted
integration data needs its original integration encryption key after restoration.

The Go backup tool takes session advisory lock `(73119020,1)`, also used by API
upload/delete transactions, then opens a read-only repeatable-read transaction.
`pg_export_snapshot()` supplies the exact snapshot used by `pg_dump --snapshot`.
Referenced file bytes are copied while that lock remains held. During capture,
uploads/deletions return the existing retryable response; visits and other database
operations are not globally paused. External filesystem writers must not bypass
this protocol. Do not run concurrent migrations during capture.

The lock is released before remote upload. Missing files, symlinks, invalid paths,
size mismatches, dirty migrations, byte limits or dump errors fail the whole job.
`row_security=off` makes insufficient backup-role access fail rather than silently
capture a tenant-filtered inventory. Use a dedicated read-capable role with the
required RLS bypass, not a public application login or a superuser where avoidable.

Local archives remain plaintext in a `0700` directory with `0600` files. Use host
disk encryption and access controls. Restic encrypts the remote snapshot; it does
not encrypt the local spool. SHA-256 detects corruption, not malicious replacement
of both an archive and its checksum. Trust and protect the repository credentials.

## Provisioning after host selection

1. Build `infrastructure/backup/Dockerfile` from the approved release and record
   its immutable image digest. The helper rejects mutable tags.
2. Confirm the exact Compose project, existing `tappix_uploads` volume and network
   containing the database endpoint. The helper checks the volume's Compose labels
   and mounts it read-only. It must never create an empty replacement volume.
3. Provision an independent repository and strong separately recoverable restic
   password using [offsite-backups.md](offsite-backups.md). Restrict permissions,
   enable provider versioning/immutability where supported and set storage/billing
   limits. No purchase, bucket initialization or remote pruning is automatic.
4. Configure the service, run one backup and a restore check, then enable its timer.

Example non-secret settings (replace identifiers, do not run as-is):

```ini
[Service]
Environment=TAPPIX_BACKUP_IMAGE=registry.example/tappix/backup@sha256:REQUIRED_64_HEX
Environment=BACKUP_UPLOADS_VOLUME=PROJECT_tappix_uploads
Environment=BACKUP_COMPOSE_PROJECT=PROJECT
Environment=BACKUP_DOCKER_NETWORK=PROJECT_default
Environment=BACKUP_UPLOADS_GID=10001
Environment=BACKUP_MAX_BYTES=21474836480
Environment=BACKUP_OFFSITE_ENV_FILE=/etc/tappix/backup.env
```

The service already sets `BACKUP_SCOPE=full` and `BACKUP_REQUIRE_OFFSITE=true`.
Without storage configuration it fails; it cannot count a local dump as offsite
success. The API image currently writes as group 10001; the backup container adds
that supplementary group with all capabilities dropped, instead of weakening file
permissions. Adjust only after verifying a changed runtime UID/GID policy.

The existing `DATABASE_URL` environment supplies the selected database. Host
administrators/Docker can inspect container environments; credentials are not put
in argv or logs. Custom TLS certificates need separately reviewed container mounts;
never disable certificate checks to work around missing certificates.

The scheduled timer runs daily at 02:15 UTC with up to 15 minutes jitter and missed
run catch-up. These are pilot defaults, not an agreed recovery objective. The tool
limits total archive bytes (20 GiB default), file count (100,000), runtime (2 hours),
container CPU (1) and memory (512 MiB). The service timeout is 3 hours; slow remote
storage can exceed it and must produce failure. Disk needs space for the staged
database dump, bundle, retained copies and restore drill. Size limits are not
provider billing caps. Local retention is 14 days by default, only after success.
Remote retention remains operator-controlled; monitor capacity and failed/stale
backup alerts. Automatic deletion of remote recovery points is not enabled.

## Verify and recover without overwriting live data

After downloading the trusted restic snapshot to a private staging directory,
verify the encrypted repository with `restic check --read-data`. With the pinned
tool image available locally, run:

```sh
TAPPIX_BACKUP_IMAGE='registry.example/tappix/backup@sha256:REQUIRED_64_HEX' \
  node infrastructure/scripts/verify-full-backup.mjs /private/staging/tappix-TIMESTAMP-SUFFIX.tar
```

This checks the archive checksum, safely extracts into a new temporary directory,
checks every upload hash, restores PostgreSQL in a disposable network-isolated
container, checks migration history and cross-company relationships, and compares
the active restored file inventory to the manifest. Temporary restored data is
removed. The returned fingerprints are evidence for 17 critical tables, not a
semantic validation of every application function. Restore only trusted archives:
a PostgreSQL dump contains executable SQL.

For an actual recovery, use the tool's `restore /restore/new` command with the
archive on stdin and a private empty destination mounted at `/restore`. Existing
destinations, path traversal, duplicate entries and links are refused. Restore
`database.dump` into a NEW database; move verified uploads into a NEW volume with
the API's expected owner/group and `0750` directories / `0640` files. Preserve the
old database and volume until the new system passes registration, visit, reward,
file download and analytics checks. Never point the verifier at a live database.

Start recovery with a fresh Redis/session namespace; do not reuse a session store
from a different recovery point, which could undo revocation when database epochs
go backwards in time. Require fresh logins. Retain the matching release image and
encryption keys separately; do not roll back to a release before migration 54's
company-session enforcement. Test full off-host recovery on the chosen hosting
environment before accepting client data, and record actual recovery time/RPO.

## Repeatable local evidence

```sh
docker build -f infrastructure/backup/Dockerfile -t tappix-backup:test .
TAPPIX_FULL_BACKUP_TEST_IMAGE="$(docker image inspect --format '{{.Id}}' tappix-backup:test)" \
  node --test infrastructure/scripts/full-backup.test.mjs
```

The test uses its own internal network, temporary PostgreSQL and labelled upload
volume with synthetic data. It checks exact database fingerprints, uploaded bytes,
file inventory, busy-lock failure and missing-file failure. Go unit tests cover
corruption, traversal, symlinks, byte limits and refusing an existing destination.
CI has a dedicated `full-backup` job; no production or cloud secrets are required.

On 2026-11-05 the local full-backup test passed with migrations through 59. It
restored exact table fingerprints and PNG bytes, rejected a mismatched file
inventory, a missing attachment and a dirty migration, and verified both supported
migration-ledger formats. The source was disposable PostgreSQL plus a synthetic
upload volume. The network/recovery/offsite safeguards suite also passed 76 tests;
one optional real-restic local-repository test was skipped because no restic
binary was configured. These results do not verify any external storage account,
production attachment inventory or recovery after losing the original host.

Design references checked 2026-10-20: [PostgreSQL synchronized snapshots](https://www.postgresql.org/docs/17/app-pgdump.html)
and [restic backup snapshots](https://restic.readthedocs.io/en/stable/040_backup.html).
