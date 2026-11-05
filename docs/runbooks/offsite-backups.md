# Encrypted offsite backups

Update 2026-10-20: the scheduled service now requires a coordinated **database
and uploads bundle** and external storage. See [full backup and recovery](full-backups.md)
for image/volume/network configuration and verification. Nothing is enabled until
a host and external repository are provisioned. Database-only manual mode remains
available explicitly for database maintenance, not complete disaster recovery.

## Backup Alerts

Production monitoring now scrapes a private `backup-metrics` textfile exporter.
It has no published port, Docker socket, host networking or host filesystem mount.
Only `/var/lib/tappix/backup-metrics` is mounted read-only; default host collectors
are disabled. Its records contain fixed numeric statuses/timestamps, not database
URLs, dump filenames, customer records or provider credentials.

Before starting production Compose, create this dedicated directory:

```sh
sudo install -d -o root -g root -m 0755 /var/lib/tappix/backup-metrics
```

The supplied systemd backup unit sets `BACKUP_METRICS_DIR` and ensures the same
state directory exists. Do not mount the actual dump or credential directory into
the exporter. Run the backup under the owner of the status directory; its parent
path must also be administrator-controlled. A custom path requires updating both
the service and Compose mount. Do not populate dummy successful timestamps.

After acquiring the existing backup lock, the job atomically publishes start and
completion status. Concurrent refused jobs cannot overwrite the active job's state.
Failed runs preserve previous successful timestamps. A local-only run cannot refresh
the offsite success timestamp. Success means the configured job completed, including
remote snapshot acknowledgement when enabled; it does not mean a restore was tested.

Operational thresholds below are proposed pilot defaults, not measured SLOs:

| Alert | Trigger | First action |
| --- | --- | --- |
| `TappixBackupFailed` | Finished job failed for 2 minutes | Check the unit result, protected logs, free space and storage access; retain existing dumps. |
| `TappixBackupStale` | No successful job in 36 hours, or never succeeded, for 15 minutes | Check timer enablement and latest successful run; rerun after finding the failure. |
| `TappixOffsiteBackupStale` | No confirmed external upload in 36 hours, or never uploaded, for 15 minutes | Check explicit offsite enablement, credentials and remote repository access. Local success cannot clear this alert. |
| `TappixBackupStuck` | Started but not finished for over 4 hours, for 5 minutes | Inspect the process and unit timeout; never clear a lock while its owner is running. |
| `TappixBackupMonitoringMissing` | Exporter absent/down, invalid or missing metrics for 15 minutes | Check exporter target, read permissions and the status directory; absence is not a successful backup. |

The 36-hour threshold allows the daily schedule plus a 12-hour grace period; the
4-hour threshold is above the unit's 3-hour maximum. Adjust these to the agreed
recovery objective after observing real backup durations. Offsite is still opt-in
for local scripts, but production monitoring intentionally warns when it is not
configured. Resolve the setup gap rather than silencing the warning for launch.

Pre-lock errors (invalid destination/permissions, missing environment, refused
concurrent run) do not write a new result. Missing/stale state still alerts, but
this is not an immediate alarm for every possible service-start failure. SIGKILL
or host loss can leave an unfinished state; the stuck/stale rules detect this when
monitoring is available. Same-host monitoring cannot report total host loss by
itself: the independent external availability monitor remains required.

Notifications use the existing Alertmanager receiver with failure and recovery
messages. Test without real credentials using `npm run test:monitoring`; it checks
rule transitions, a real exporter and a Telegram mock. Before deployment, also
verify real delivery with the rotated ops bot and chosen server. Do not treat the
local mock as proof that production Telegram delivery is configured.
An Alertmanager RESOLVED message means the rule stopped firing, not proof of a
successful restore. Check fresh successful timestamps and monitoring availability;
missing metrics have their own alert and must not be interpreted as recovery.

References checked 2026-10-09:
[node_exporter textfile collector](https://github.com/prometheus/node_exporter#textfile-collector)
and [Prometheus batch-job instrumentation](https://prometheus.io/docs/practices/instrumentation/#batch-jobs).

Status: implemented but **not provisioned or enabled**. No production host,
storage provider, credentials, or live off-host recovery evidence has been
selected. This runbook does not claim disaster recovery readiness.

## Coverage and recovery boundary

`infrastructure/scripts/backup-production.sh` supports `BACKUP_SCOPE=full` (the
scheduled service) or `database` (legacy manual default). Full mode packages the
PostgreSQL custom-format dump, active referenced uploads and their SHA-256 manifest
inside one `.tar`, plus a SHA-256 sidecar. Restic encrypts that pair before storage.
Database-only mode still produces `.dump` plus checksum and excludes uploads.
Neither mode copies production configuration, recovery keys or all Docker volumes.
The isolated database verifier compares 17 critical tables when given an expected
snapshot. The full verifier additionally checks upload hashes and database inventory.

Local dumps remain unencrypted custom-format files with mode `0600`, in a
directory tightened to `0700`. Restic provides offsite encryption; it does not
encrypt these local files. Restrict host access and use host disk encryption
where required. Protect the restic password separately from the repository and
keep a recoverable copy outside the production host.

`BACKUP_DIR` must be absolute and, after resolving symlinks and `..`, name a
dedicated `tappix-backups` directory or end in `backups/tappix` (the default is
`/var/backups/tappix`). Its parent must already exist. The job rejects filesystem,
system, and generic shared roots before creating the leaf or changing permissions.
Keep this directory exclusively for this job; do not repurpose an existing shared
directory under one of these names. Retention considers only immediate regular
files, never nested directories or symlink targets.

## Interface and prerequisites

- Without `BACKUP_OFFSITE_ENV_FILE`, only a manual job with
  `BACKUP_REQUIRE_OFFSITE=false` (default) can run locally. The service requires true.
- Setting it to an absolute private file path opts into configuration validation.
- `BACKUP_OFFSITE_ENABLED=false` explicitly keeps a permitted manual job local-only;
  it fails the scheduled service rather than reporting external success.
- `BACKUP_OFFSITE_ENABLED=true` requires valid credentials and an accessible,
  already initialized repository before the dump starts. Missing configuration,
  restic, password, DNS, TLS, or repository access fails the whole job.
- Supported repositories: `s3:https://HOST/BUCKET/PREFIX` and
  `rest:https://HOST/REPOSITORY/`. S3-compatible storage is supported without
  selecting a provider. REST requires explicit username and password.
- Local paths, local restic repositories, SFTP/rclone, HTTP, embedded URL
  credentials, percent escapes, query strings, and fragments are rejected.
  Targets must resolve exclusively to public addresses and cannot match a local
  interface. Private-network-only backup servers are intentionally unsupported.

The host needs Docker, the existing PostgreSQL 17 image, Node.js 22 or newer,
restic (the fixture integration was tested with 0.19.1), and SHA-256 utilities.
Install restic from a trusted release and verify its checksum before use. Keep
the executable and service PATH writable only by trusted administrators.

Address checks catch local misconfiguration; they cannot attest to physical
off-host placement, NAT/hairpin routing, endpoint redirects, DNS changes after
validation, or independent failure domains. Before enabling, verify actual
storage placement and restrict egress to the selected endpoint. Restic verifies
HTTPS certificates using system trust. The helper does not permit arbitrary
restic options, TLS bypasses, inherited proxies, password commands, or cloud
profiles. Host administrators and the backup account remain trusted.

## Prepare private configuration

After storage is chosen, provision and initialize the repository **manually**
using restic's documented procedure and securely supplied credentials. The job
does not initialize repositories or create storage accounts/buckets. Confirm
that the repository is on independently operated storage before uploading data.

Install `.env.backup.example` as `/etc/tappix/backup.env`, outside the checkout.
Use a private parent directory (for example `0700`) and a `0600` config file
owned by the account running the backup service (root in the supplied unit).
Create the separate restic password file with the same ownership and private
permissions. Symlinks, hardlinks, empty credential files, and files accessible
to other users are rejected. Parent directories must be protected against other
users replacing their contents. Never commit either real file.

The format is literal `KEY=value`, one setting per line. Blank lines and whole
comment lines are allowed. No shell sourcing, quotes, interpolation, `export`,
inline comments, or duplicate/unknown settings. Values may contain spaces and
equals signs. Use the example's allowlisted keys only. S3 requires explicit
access and secret keys; a session token and region are optional. Empty optional
settings may be omitted. Do not put backup credentials in `.env.production`,
Compose, shell command arguments, or logs.

Set `BACKUP_OFFSITE_ENABLED=true` only after completing that preparation.
The production DSN still comes from the existing production environment. The
dump helper parses a single-host PostgreSQL URI into `PGHOST`, `PGPORT`,
`PGDATABASE`, `PGUSER`, `PGPASSWORD` and allowlisted libpq environment settings,
never a credential-bearing `pg_dump` or Docker argument. TLS settings are
preserved. Duplicate or unsupported URI query parameters fail closed; keyword
DSNs and multi-host URIs are unsupported. Node is required even in local-only
mode. Privileged users and the Docker daemon can still inspect
container environments; this change does not protect against a compromised host.

Custom PostgreSQL certificate paths (including `sslrootcert`, `sslcert`, and
`sslkey`) are interpreted inside the temporary `postgres:17-alpine` container.
This job does not mount host certificate files into it. Use a connection supported
by the container's system CA trust, or provision separately reviewed certificate
mounts before enabling a deployment that needs custom files. Do not weaken
`sslmode` to work around missing certificates; host-specific TLS validation
remains pending host selection.

## Manual check and opt-in scheduling

These commands are for the operator after host/storage approval and provisioning;
they were not run against production during implementation.

```sh
sudo node /opt/tappix/infrastructure/scripts/backup-offsite.mjs check /etc/tappix/backup.env
```

`check` verifies configuration and opens the encrypted repository with restic.
It prints `enabled` only after that succeeds, or `disabled` for explicit local
mode. It does not upload a snapshot.

Install the owned service/timer files as described in the existing production
runbook, and add this service drop-in with `sudo systemctl edit tappix-backup.service`:

```ini
[Service]
Environment=BACKUP_OFFSITE_ENV_FILE=/etc/tappix/backup.env
```

Do not add the credential file as a systemd `EnvironmentFile`; the Node helper
checks permissions and parses it without executing its contents. The service
continues to load `/opt/tappix/.env.production` for the database connection.
Also configure the pinned full-backup image, upload volume/project and Docker
network as described in [full-backups.md](full-backups.md). Then run one manual job
and inspect its exit status before scheduling:

```sh
sudo systemctl daemon-reload
sudo systemctl start tappix-backup.service
sudo systemctl show tappix-backup.service -p Result -p ExecMainStatus
sudo journalctl -u tappix-backup.service --since today
```

After successful backup and recovery checks, explicitly enable the timer:

```sh
sudo systemctl enable --now tappix-backup.timer
```

It runs at 02:15 UTC with up to 15 minutes of jitter and catches missed runs.
Installation alone does not enable it. Alternatively, keep the timer disabled
and use a root cron entry to start the same configured service:

```cron
15 2 * * * /usr/bin/systemctl start tappix-backup.service
```

Cron uses the host's timezone. Use only one scheduler. Calling the service keeps
the existing environment loading, process-group termination, private temporary
directory, restrictive umask, core-dump limit, and three-hour job timeout.
There is no restart loop. Monitor failed units and overdue successful snapshots.
Disabling the timer stops future scheduled jobs. Removing the external config or
setting it disabled makes the scheduled service fail; it cannot silently switch
to local-only success.

## Failure behavior and retention

Restic is the sole upload mechanism. The helper checks the archive checksum,
requires exit code zero (including rejecting restic's partial-backup status),
requires a complete snapshot ID, and reads that exact snapshot back from the
repository before reporting `Encrypted offsite snapshot confirmed.` This is
snapshot metadata confirmation, **not a full data read or a database restore**.

The shell prints the local dump path only after all required steps succeed.
Local retention (14 days by default) runs only after required offsite confirmation.
On upload failure, completed local dumps/checksums are retained and the job fails.
No remote `init`, `forget`, `prune`, or `unlock` is automated. Remote retention,
immutability, access policy, quota and cost limits remain operator decisions.
Restic may create/remove its normal repository locks during reads and uploads.

Each restic operation has a one-hour timeout. Its output and errors are suppressed
except for fixed status messages, to keep credentials and filenames out of logs.
Failures may leave restic partial packs or locks; inspect with trusted operator
tools and follow restic's recovery guidance. Never automatically remove a lock
without confirming that the owning backup process is stopped.

The local `.backup-production.lock` prevents concurrent jobs. Catchable failures
and signals remove owned temporary files; a checksum failure may leave a complete
dump without a checksum. SIGKILL or host failure may leave staging/locks behind.
Verify no job is running before removing stale local lock/staging directories.
Deletion is normal filesystem deletion, not a secure wipe. Avoid shell tracing
when working with credentials. For a retry of a complete dump/checksum pair:

```sh
sudo node /opt/tappix/infrastructure/scripts/backup-offsite.mjs upload /etc/tappix/backup.env /var/backups/tappix/tappix-TIMESTAMP-SUFFIX.dump
```

That retry uploads just the supplied pair; it does not run local retention.

## Recovery and evidence still required

From a separate recovery machine, supply the repository credentials and password
securely, list snapshots and select the intended full snapshot ID. Use restic
`check --read-data` and restore that snapshot into a private staging directory.
Do not restore over production. Locate the restored dump and sidecar together;
the checksum sidecar records the original absolute path, so verify by digest
using the existing verifier, which supports relocated archives:

```sh
sh infrastructure/scripts/verify-production-backup.sh /private/restore/path/tappix-TIMESTAMP-SUFFIX.dump
```

That verifier is for legacy database-only dumps. For a full `.tar`, use
`verify-full-backup.mjs` as described in [full-backups.md](full-backups.md).
Record snapshot ID, timestamps, verification result, recovery duration and agreed
RPO/RTO without recording credentials or customer data.

Implementation tests use fake Docker/restic executables and disposable fixtures:

```sh
node --test infrastructure/scripts/backup-offsite.test.mjs
TAPPIX_OFFSITE_TEST_RESTIC=/absolute/path/to/trusted/restic node --test infrastructure/scripts/backup-offsite.test.mjs
```

The second command also initializes a disposable **local test repository**,
substitutes it only inside the test executable, checks encrypted fixture storage,
rejects a wrong password, reads all repository data, and restores fixture bytes.
It does not bypass the production remote-only validator. Without that explicit
binary path the integration test is reported as skipped. Neither test exercises
real off-host transport, provider authorization, production dumps, or uploaded
files. CI/package registration is managed separately from these owned files.

Pending: select host and independent storage; provision credentials and a strong
recoverable password; manually initialize the repository; verify host runtime,
network/TLS and systemd behavior; run an authorized off-host upload and separate
recovery drill; set monitoring, RPO/RTO, remote retention and storage cost limits.

References: [restic repository setup and environment credentials](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html),
[restic backups and exit status](https://restic.readthedocs.io/en/stable/040_backup.html),
[PostgreSQL 17 pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html).
