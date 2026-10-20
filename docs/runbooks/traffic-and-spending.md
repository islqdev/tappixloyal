# Traffic, Database and Spending Guardrails

Status: code/configuration hardening on 2026-10-09, not a production deployment.
Existing local stacks, database records and real provider credentials were not changed.

## Enforced Application Limits

| Boundary | Limit / behavior |
| --- | --- |
| API global admission | 12,000 admitted requests per 60-second fixed TTL window, shared Redis |
| Per-IP total | 240 requests per 60-second window |
| Public/business group | 120 requests per IP per 60-second window, shared across paths |
| Customer/auth group | 120 requests per IP per 60-second window |
| Login, registration, reset, OTP/email entry points | 10 requests per IP per 60-second window, shared group |
| Staff customer lookup | 20 requests per IP per 60-second window |
| Public health | 30 requests per IP per minute; loopback health and authenticated metrics remain available |
| API concurrency | 128 in-flight requests per process; upload handler has a separate 4-request limit |
| Request size | API maximum 10 MiB, JSON decoder maximum 1 MiB; Caddy maximum 10 MB |
| Network timeouts | Headers 5s; body 30s; response 60s; idle 60s |
| Database | Pool maximum 20; connect 5s; statement 30s; lock 5s; idle transaction 30s |
| Redis | Pool 20; connect 3s; read/write/pool wait 2s |
| Upload storage (2026-10-20, pending deployment) | 250 MiB / 1,000 active files per company; 2 GiB / 8,000 active files globally; atomic check and insert under a PostgreSQL advisory lock |
| Customer CSV (2026-10-20, pending deployment) | 10,000 rows by default, 16 MiB output, 30s query context; one export per tenant and two global database slots; overflow rejects before sending CSV |
| Report queue (2026-10-20, pending deployment) | 100 queued/processing jobs per company, 1,000 globally; admission serialized across replicas; at most 20 recipients per report, including existing schedules at delivery |

Rate-limit checks are atomic. IP/group rejections do not consume global admission.
Global admission blocks new per-IP keys once exhausted. Random paths cannot
create fresh quotas or unbounded metrics labels. Redis failures reject application
traffic with 503; overload gives 429 or 503 with Retry-After. Fixed-window bursts
around expiry remain possible; these are not smooth request-per-second limits.
NAT/shared networks share quotas, so measure legitimate traffic before scaling.
Production ignores development-only rate overrides.

Caddy overwrites X-Real-IP with its socket peer. The API validates IP syntax and
only trusts forwarding from the private proxy network. Do not expose the API
directly. Adding a CDN requires configuring its exact trusted proxy ranges and
verified client-IP handling; the current configuration will otherwise group
visitors by CDN address. Do not blindly trust Internet forwarding headers.

Files are streamed instead of read fully into memory; HEAD/conditional/range
responses use the standard HTTP handler. Upload temporary files are cleaned up.
Docker logs rotate at 3 x 10 MB per service, containers have memory/CPU/PID bounds,
and Prometheus has a 1 GB retention target in addition to 15 days. WAL/head data,
uploads, backups and image layers are NOT covered by that retention target.

## Database Privileges

Production requires PostgreSQL `sslmode=verify-full` and `REDIS_TLS=true` with
certificate validation. Supply the provider CA if not trusted by the image;
do not work around certificate failures by disabling verification.

The runtime role must be separate from the migration owner. Startup rejects
superuser, role/database creation, replication, server-file/program privileges,
unsafe inherited/reachable roles, user-schema DDL and relation ownership.
The deployment script requires a separate `MIGRATION_DATABASE_URL`, supplied only
to the deployment process and unset before starting Compose. Do not put that
credential in the API env file. Grant the runtime role USAGE on the application
schema, required table DML and sequence usage, including default privileges for
future migrations. Do not grant ownership or migration-role membership.

Important transitional limitation: existing handlers and background jobs issue
raw tenant-filtered SQL, without setting `app.company_id` for PostgreSQL policies.
They currently require a dedicated LOGIN BYPASSRLS service role. Startup checks
this explicitly to avoid healthy-looking deployments with broken login/workers.
This role is NOT a superuser, but it can access all tenants allowed by its DML
grants. Tenant isolation remains enforced by application authorization/SQL.
Full database-enforced tenant isolation needs a separate scoped-transaction and
worker/platform access redesign. Never claim existing RLS policies alone provide it.

The isolated launch runner now exercises real workflows with this non-owner
DML service role. It does not change roles in any existing database. Production
network access lists, encryption at rest, backup restore drills and provider
credentials still need verification on the chosen host. Migration/bootstrap tools
now parse their PostgreSQL URLs and require one unambiguous verify-full setting,
including detection of encoded duplicate parameters. These tools require Node.js
22+ on the deployment host, alongside Git and Docker.

## Expenses: What Is and Is Not Capped

`PAID_EGRESS_ENABLED=false` is the safe production default. The guard runs before
SMTP and WhatsApp network calls, including OTP, recovery, campaigns and report
attachments. It prevents those new sends, including email sign-in/recovery.
It does not cancel sends previously accepted by a provider. Telegram operations
alerts are separate; no paid Telegram broadcast option is enabled here.

This is a kill switch, NOT a currency-denominated monthly ledger or invoice cap.
Setting it to true removes that block. Do not enable it before the owner supplies
the budget, actual providers/tariffs and approved hard-stop controls. No new paid
provider, AI scan, auto-top-up or autoscaling was enabled during this task.

No monthly GB egress cutoff, filesystem/database disk quota, AI account cap or total
hosting spend ceiling has been configured. Request/CPU/memory limits do not cap
bandwidth billing or an external provider invoice. Before launch:

1. Agree a total monthly amount and separate hosting/traffic/messaging/AI budgets.
2. Select a fixed-price plan and verify overage behavior, provider-level hard
   cutoffs, autoscaling limits and disabled automatic top-ups where applicable.
3. For paid sends, implement durable atomic pre-send reservations with conservative
   provider-specific upper costs and fail-closed behavior, plus provider caps.
   A notification threshold by itself is not a hard limit.
4. Keep credentials per service, narrowly scoped and out of browser bundles.
   If any real key was ever published, revoke/rotate it; deleting a file alone
   does not invalidate the key or remove it from Git history.

The new upload limits account for active `files` records, not orphan files,
temporary files, tombstone rows, backup archives or database volume growth.
Failed physical deletion does not release quota. A crash between filesystem and
database operations still needs reconciliation; this is not a filesystem quota.
The defaults are conservative pilot settings, not a promised tariff allowance.
Configure them in the API environment using `UPLOAD_COMPANY_MAX_BYTES`,
`UPLOAD_TOTAL_MAX_BYTES`, `UPLOAD_COMPANY_MAX_FILES`, `UPLOAD_TOTAL_MAX_FILES`,
`EXPORT_MAX_ROWS`, `REPORT_COMPANY_QUEUE_LIMIT`, `REPORT_TOTAL_QUEUE_LIMIT`.
Zero/negative/invalid values fall back to defaults instead of disabling protection.
`EXPORT_MAX_ROWS` cannot exceed 100,000; the 16 MiB byte cap still applies.
All writer replicas must be upgraded together: old code does not acquire these
locks. The current runtime role must retain visibility across tenants for global
accounting; switching to tenant-scoped RLS requires a separate quota mechanism.

Queue bounds limit pending work, not monthly sends or retained report artifacts.
Finished records, schedules and notification history still need a retention
policy. Campaign audience selection is capped at 500, and atomic draft claiming
prevents concurrent requests from sending the same campaign twice; it does not
limit the aggregate number of distinct campaigns. Keep paid egress disabled until
durable cost reservations and provider hard caps are configured.

## DDoS and Alert Response

These controls reduce application-level resource exhaustion. They do not stop a
network flood from saturating the host link, or bound traffic to Next.js/static
files. Choose host/CDN edge DDoS protection, configure firewall access to the
origin, restrict database/Redis ports to authorized private clients, and verify
actual deployment rather than assuming the repository configuration is active.

`TappixTrafficRejected` reports sustained quota/capacity rejection.
`TappixTrafficProtectionUnavailable` reports limiter failures. On alert, inspect
Redis/dependency health and legitimate shared-IP usage first; do not automatically
raise limits. Keep monitoring on a separate host for whole-server outages.
Notifications were tested with a Telegram mock, not real delivery to an owner.

## Secret Scan Scope

Offline Gitleaks v8.30.1, redacted output: history scan across 146 commits and
normalized source scan had no findings with the existing narrow fixture allowlists.
An additional scan including generated builds found 35 matches: 13 generated
Next.js server/cache keys, 19 refresh-signature/vendor-hash false positives, and
3 synthetic fixture/documentation matches caused by absolute-path allowlists.
No checked server-manifest key appeared in the 1,101 checked static/public files.
This does not certify live credential stores or deployed images. Keep `.next/server`
and build cache private; do not serve them or publish them as static assets.

## Sources Checked 2026-10-09

- [Caddy request body limits](https://caddyserver.com/docs/caddyfile/directives/request_body)
- [Docker Compose resource/logging controls](https://docs.docker.com/reference/compose-file/services/)
- [PostgreSQL certificate verification](https://www.postgresql.org/docs/current/libpq-ssl.html)
- [PostgreSQL session timeouts](https://www.postgresql.org/docs/current/runtime-config-client.html)
- [Cloudflare DDoS protection scope](https://developers.cloudflare.com/ddos-protection/)
- [Go security patch release history](https://go.dev/doc/devel/release)

## Verification

- Go toolchain, Docker build, module minimum and CI pins updated from 1.26.8 to
  1.26.9 after govulncheck reported ten reachable standard-library advisories.
  Repeat govulncheck v1.8.0 reports zero reachable vulnerabilities and zero in
  imported packages. It still reports GO-2026-5932 for the unused, unmaintained
  openpgp package inside x/crypto; Tappix does not import that package. No advisory
  suppression was added. npm audit reports zero vulnerabilities.
- Go tests pass on 1.26.9. The dedicated PostgreSQL privilege test and Redis
  admission/atomicity/expiry tests ran against disposable containers. Other Go
  integration fixtures requiring their own database variables were skipped.
- Ten deployment-security tests pass, covering build-context exclusions, demo
  database rejection, separate migration credentials and parsed TLS validation.
- Caddy 2.10 validates the actual configuration. Compose resolves resource/log
  limits for all six services and publishes only Caddy ports 80/443.
- Monitoring configuration and HTTP/content/TLS probes pass, including Telegram
  mock FIRING/RESOLVED notifications. No real notification or paid provider call
  was made. Paid sender tests confirm zero network sends when disabled.
- Live workflow through Caddy with the restricted runtime role passed again on
  the rebuilt Go 1.26.9 API: `artifacts/tappix-launch-live-6a63e9e3-a129-4196-ba6a-e6e8b579bc4a`.
  Real registration/visit/reward/database reconciliation passed; changing the
  supplied X-Real-IP did not reset quota. The synthetic stack cleaned up fully.
