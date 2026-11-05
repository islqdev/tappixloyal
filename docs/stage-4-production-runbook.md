# Tappix Stage 4 production runbook

This runbook prepares and operates a real deployment. It does not claim that a server or provider is live until the evidence table is filled from that environment.

## Current status

The table below records the earlier infrastructure preparation. Before executing
this runbook, close the blockers in the [2026-09-30 release review](release-readiness-2026-09-30.md).
The current public-release verdict is NO-GO, not simply waiting for server access.

| Area | Status | Evidence / blocker |
|---|---|---|
| Production deployment | PREPARED, NOT APPROVED | Host/domain/registry, approved legal documents and final release evidence remain required. |
| Poster | READY FOR CREDENTIALS | Adapter and automated tests exist; no real Poster token/account supplied. |
| iiko | BLOCKED | No implemented adapter and no real account. |
| Syrve | BLOCKED | No implemented adapter and no real account. |
| Kaspi | READY FOR ACCESS DISCOVERY | Only the canonical inbound contract exists; merchant API/access is unconfirmed. |
| WhatsApp | READY FOR CREDENTIALS | Cloud API transport exists; no WABA credentials or destination phone supplied. |
| Email | READY FOR CREDENTIALS + DNS | SMTP works against Mailpit; no production provider or domain DNS access supplied. |
| Pilot | NOT STARTED | Pilot business and consented participants not supplied. |

## Environment boundaries

- Development uses `docker-compose.yml`, local Postgres/Redis/Mailpit, and may seed fixtures only with `TAPPIX_SEED_DEMO=1`.
- CI creates disposable volumes and explicitly enables fixtures.
- Production uses `docker-compose.production.yml` and `.env.production`. It never starts Mailpit, never runs `seed-demo.sh`, and expects separate TLS-enabled PostgreSQL and authenticated Redis endpoints.
- Never copy a development database or `.env` to production. Keep `.env.production` mode `0600`; it is gitignored.
- Use separate provider applications/credentials and separate database/Redis instances for staging if staging is introduced.

## Before first deployment

1. Create an Ubuntu/Debian host with Docker Engine + Compose and enough encrypted disk for uploads and monitoring. Follow the [network boundary checklist](runbooks/production-network.md): SSH only from an approved administrator source, public 80/443 only as required by the reviewed edge/certificate design, IPv4 and IPv6 covered.
2. Point the approved application domain to the host. `APP_DOMAIN` is configuration, never compiled into the application.
3. Provision PostgreSQL with TLS and automated provider snapshots, and Redis with authentication on private networking. Do not expose either to the Internet.
4. Copy `.env.production.example` to `.env.production`, replace all `REQUIRED_*` values, set mode `0600`, and use `repository@sha256:...` references from the approved `release-images.json` artifact produced by `Build production images`. Tags named after a commit are still mutable.
5. Create `infrastructure/secrets/metrics_token` from exactly `METRICS_TOKEN`, mode `0600`. It is gitignored.
6. Generate independent secrets, for example `openssl rand -hex 32`; never reuse JWT, database, Redis, integration or metrics secrets.
7. Leave all SMTP fields blank together and all WhatsApp fields blank together until credentials exist. A partially configured provider fails startup.

Core required values: `APP_ENV`, `APP_DOMAIN`, `APP_URL`, `API_URL`, `WEB_ORIGIN`, `ACME_EMAIL`, `DATABASE_URL`, `REDIS_ADDR`, `REDIS_PASSWORD`, `JWT_SECRET`, `INTEGRATION_ENCRYPTION_KEY`, `METRICS_TOKEN`, `RELEASE_SHA`, `TAPPIX_API_IMAGE`, `TAPPIX_WEB_IMAGE`.

## Deploy

```sh
git fetch origin main
git checkout --detach <approved-sha>
cp /secure/location/tappix.production.env .env.production
chmod 600 .env.production infrastructure/secrets/metrics_token
sh infrastructure/scripts/deploy-production.sh .env.production
```

The script refuses dirty code, non-digest images, release/SHA mismatch, missing
monitoring secrets, non-production mode, non-TLS PostgreSQL and unsafe resolved
Compose networking. It pulls images before applying migrations, then starts
monitoring and API/web, waits for internal health, enables Caddy and verifies
public HTTPS. Caddy handles HTTP-to-HTTPS and ACME renewal. See the
[release and rollback procedure](runbooks/release-and-rollback.md) for approval
and schema-compatibility requirements. Passing local tests is not a deployment.

After deployment record:

```sh
curl -fsS https://$APP_DOMAIN/health
docker compose --env-file .env.production -f docker-compose.production.yml ps
docker compose --env-file .env.production -f docker-compose.production.yml logs --since=10m api
```

`/health` reports PostgreSQL, Redis, workers, migration version and `RELEASE_SHA`. It returns 503 if a required dependency or workers are unavailable. Production logs are structured JSON at INFO/WARN/ERROR; DEBUG is suppressed in production. Request logs use normalized routes and should not contain request bodies or tokens.

## First superadmin

After migrations, create exactly one unpredictable administrator. The bootstrap refuses demo passwords, weak passwords, non-TLS databases and a second active superadmin.

```sh
set -a; . ./.env.production; set +a
export BOOTSTRAP_ADMIN_EMAIL='<approved operator email>'
export BOOTSTRAP_ADMIN_PASSWORD='<unique password from password manager>'
sh infrastructure/scripts/bootstrap-superadmin.sh
unset BOOTSTRAP_ADMIN_PASSWORD
```

Enable MFA immediately. Create the pilot owner through the normal invitation/onboarding flow; never seed a company in production.

## Monitoring and daily operations

Prometheus is private and scrapes authenticated `/metrics`. Alerts cover API
down, repeated 5xx, workers not ready and integration failures. The isolated
Telegram outage/recovery drill passed; permanent monitoring and the off-host
observer still need deployment. See [alerting](runbooks/tappix-alerts.md). Rotate
the operations token shared in chat before deploying; no public dashboard is exposed.

Daily operator check:

```sh
set -a; . ./.env.production; set +a
sh infrastructure/scripts/operational-check.sh
```

Also review Caddy certificate expiry/renewal logs, Prometheus active alerts, recent integration history and support questions. Do not send customer payloads to an error tracker. No Sentry project was present or supplied, so Sentry is not marked configured.

## Backups and restore drill

Configure the pinned backup image, existing upload volume, Compose project/network
and encrypted offsite storage using [full backups](runbooks/full-backups.md) and
[offsite backups](runbooks/offsite-backups.md). Then install the provided systemd
unit/timer without enabling the timer yet:

```sh
sudo cp infrastructure/systemd/tappix-backup.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start tappix-backup.service
sudo systemctl status tappix-backup.service tappix-backup.timer
```

The scheduled service requires `BACKUP_SCOPE=full` and working offsite storage.
It produces a coordinated `.tar` containing `database.dump`, active referenced
uploads and a manifest, mode `0600`, with a SHA-256 sidecar. Local retention
defaults to 14 days and runs only after successful backup and required offsite
upload. Each scope prunes only its own format: database-only success cannot
remove full bundles, and a failed full run preserves the previous full recovery
point. The newly completed archive and checksum are always retained.

Download and verify a full offsite bundle before enabling `tappix-backup.timer`.
At least monthly, repeat the full restore drill using a trusted archive and its
checksum sidecar:

```sh
TAPPIX_BACKUP_IMAGE='registry.example/tappix/backup@sha256:REQUIRED_64_HEX' \
  node infrastructure/scripts/verify-full-backup.mjs /private/staging/tappix-TIMESTAMP-SUFFIX.tar
```

Requires Node.js 22+, the locally available pinned backup image and
`postgres:17-alpine`. The full verifier checks the bundle checksum, upload hashes,
manifest migration and restored file inventory, plus database migration history,
critical tables and visit/reward company consistency. It creates disposable
containers with no network, published ports or live credentials. Extracted
plaintext and owned containers are cleaned up on completion, failure, SIGINT and
SIGTERM. SIGKILL or host failure requires operator cleanup of interrupted restore
resources. The verification database uses a 1 GiB tmpfs and 2 GiB memory cap;
larger restores need a separately reviewed capacity change. Only restore trusted archives:
[PostgreSQL warns that restoring a dump executes code from its source](https://www.postgresql.org/docs/17/app-pgrestore.html).

For database-only `.dump` archives use `verify-production-backup.sh`; legacy
`.sql.gz` archives use `verify-backup.sh`. Both require a SHA-256 sidecar and use
the disposable network-none verifier, never the source Compose cluster or a
supplied `RESTORE_TEST_DATABASE_URL`. Legacy verification reports archive
fingerprints without comparing against the changing live database. Neither
database-only format proves uploaded-file recovery.

`platform-launch-live.mjs` additionally freezes its synthetic source, creates a
custom-format dump and compares critical-table row counts and content hashes
after restoration. This proves the test data round trip, not off-host storage,
production-scale recovery time, restored grants, or uploaded-file recovery.

## Rollback

Keep `.env.production.rollback` with the previous immutable image digests and SHA,
plus the reviewed runtime settings. Application rollback is explicit:

```sh
CONFIRM_ROLLBACK=tappix sh infrastructure/scripts/rollback-production.sh .env.production.rollback
```

Migrations are not reversed automatically. Only additive/backward-compatible migrations should ship during the pilot. If a migration is incompatible, stop deployment and restore into a separate database before any production decision.

## Email domain checklist

- Verify provider ownership and approved From address/name.
- Publish provider-specific SPF and DKIM records.
- Publish DMARC first in monitoring mode, review reports, then strengthen policy.
- Verify subject, HTML/plain-text body, links, mobile rendering and delivery to a real mailbox.
- Record the DNS check time and message/provider ID. Until then status remains `READY FOR CREDENTIALS + DNS`.

## Release record

For every release record: Git SHA, immutable API/web image digests, deployment UTC time, maximum migration version, health response, latest successful offsite backup and restore UTC time, active alerts, operator and rollback image digests.
