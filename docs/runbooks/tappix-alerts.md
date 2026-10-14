# Tappix Alerting

## Status and Questions

Implemented 2026-10-08. Direct Telegram test delivery was confirmed on 2026-10-09.
The isolated full-chain drill also passed on 2026-10-09: a stopped HTTP service
triggered Prometheus/Alertmanager FIRING, then restart triggered RESOLVED; Telegram
accepted both notifications with zero failed sends. See the recorded run below.
Continuous/off-host deployment is not activated. The operations token shared in
chat must be rotated before deployment. Do not publish recipient IDs or tokens.
The default local test uses a fake Telegram API; it is not evidence of real delivery.

1. Can a guest load the site and can the API reach PostgreSQL/Redis?
2. Are server errors, latency or background job failures elevated?
3. Will someone notice if the entire VPS, DNS or TLS stops working?
4. Can the notification channel itself deliver and recover?

## Architecture

Production Prometheus scrapes existing API metrics and blackbox HTTP checks.
Alertmanager groups repeated incidents and sends Telegram FIRING and RESOLVED.
Two-minute sustained availability failures page; brief failures do not. Existing
API warning thresholds remain unchanged. These are initial operational defaults,
not measured SLOs; review noise and detection time after the first pilot week.

The external compose stack must run on a DIFFERENT host/provider. It checks
`/welcome` and `/health` through public HTTPS, including body, status, DNS and TLS.
It warns when the certificate has under seven days left. An installation on the
application VPS cannot detect or report the loss of that VPS reliably.

No AI or paid model is involved. No customer IDs, tokens or message bodies enter
alerts. Probe targets must be fixed operational URLs without credentials or PII.
Do not publish Prometheus, Alertmanager or blackbox ports to the Internet.
The external Prometheus port is loopback-only; use an SSH tunnel for inspection.

## Configure Telegram

### First-time setup

1. In the official [BotFather](https://t.me/BotFather), use `/newbot` to create a
   separate bot for Tappix operations. Do not reuse the guest-card bot.
2. Put its token in `infrastructure/secrets/alert_telegram_token` locally, mode
   `0600`. Do not paste it into chat, a shell command, or Git. Open the bot in
   Telegram and press Start (or add it to your private operations group).
3. Run `node infrastructure/scripts/telegram-alert-check.mjs --discover-chat`.
   It prints only numeric recipient IDs, not message contents. Select your own
   intended chat ID and put it in `infrastructure/secrets/alert_telegram_chat_id`,
   also mode `0600` locally. Discovery does not choose or save a recipient, change
   a webhook, or acknowledge updates with an offset; use it only on the new bot.
4. Run `node infrastructure/scripts/telegram-alert-check.mjs --check` to check
   credentials and chat access without sending anything.
5. Run `node infrastructure/scripts/telegram-alert-check.mjs --send-test` for one
   explicit test message. Confirm it arrives in your Telegram. This command does
   not enable paid broadcasts or start monitoring.

Missing files or delivery failures stop with a sanitized error. Tokens are read
from files, never passed as command arguments. The helper is covered by mock
tests; a real direct test was also sent to the configured recipient on 2026-10-09.
Official reference checked 2026-10-09: [Telegram Bot API](https://core.telegram.org/bots/api).

Use a separate operations bot, not the guest loyalty bot. The recipient must
start it, or add it to a private operations group. An @username is not sufficient:
provide the numeric chat ID. Do not change the customer bot's webhook to discover it.

Place these files on the relevant server (already excluded from Git):

- `infrastructure/secrets/alert_telegram_token`: bot token only.
- `infrastructure/secrets/alert_telegram_chat_id`: numeric chat ID, including a
  leading minus sign for a group where applicable.
- Existing `infrastructure/secrets/metrics_token`: must match the API token.

Make files readable by the container's nobody user, not world-readable. On Linux
use owner root, group 65534, mode 0640 for the two alert files; restrict their host
directory to administrators. Confirm effective container UID/GID for rootless or
user-remapped Docker. Do not put tokens in shell command arguments or logs.

Validate before deployment using `amtool check-config` in the pinned Alertmanager
image with the same three mounts as production. Verify both secret files are
readable inside that container. Deployment now refuses missing alert files and
starts monitoring before the application, so unhealthy API startup does not
prevent the observer from starting.

After configuration, the normal production deployment starts these services.
Do not run deployment from the currently dirty/unreleased worktree.

## External Observer

On the second host, populate `infrastructure/secrets/public-targets.json` using
`infrastructure/monitoring/public-targets.example.json`. Replace BOTH example
domains with the real HTTPS domain. Keep one public_web and one public_health
target. Check Prometheus Targets after startup; an empty discovery file creates
no probes and is not a healthy monitoring setup.

```sh
docker compose -p tappix-observer -f docker-compose.monitoring-external.yml config --quiet
docker compose -p tappix-observer -f docker-compose.monitoring-external.yml up -d
```

Then check both targets are up and probe_success is 1. In a disposable staging
environment, cause a two-minute endpoint failure and confirm a message arrives
in the intended chat; restore it and confirm RESOLVED. A direct test notification
alone does not verify the probe or Prometheus alert path.

Have an independent external service check the observer itself, ideally using a
second notification channel. Alertmanager cannot reliably report its own outage
through the same failed Telegram connection. Until this is configured, the
observer/Telegram outage remains a monitoring blind spot.

## Endpoint Down

Check the affected URL externally, DNS resolution and TLS first. Then check Caddy,
web and `/health` on the VPS. If the VPS cannot be reached, use the hosting console;
do not repeatedly restart all containers. Escalate to the Tappix operator/host.

## API and Dependencies

Check `/health`, container status and API logs. Separate metrics authentication
failure from API downtime. PostgreSQL, Redis and worker readiness have separate
metrics. Integration job failures require inspecting the affected queue/provider;
never retry customer sends in bulk without checking idempotency. Escalate to the
Tappix backend operator. Never paste unredacted logs or credentials into chat.

## Errors and Latency

Compare the incident with the last release and inspect failing routes. Check DB
connections and dependencies. Roll back the application image if a release caused
the regression; do not roll back schema blindly. The legacy latency alert measures
an average, not p95. Escalate to the Tappix backend operator.

## TLS Expiring

Inspect Caddy renewal logs, ACME email and domain A/AAAA records. Check ports 80/443
and provider firewall rules. Do not disable certificate validation. Escalate to the
domain/VPS operator before expiry.

## Monitoring Down

Inspect Prometheus targets and Alertmanager/blackbox logs. Check secret readability,
bot membership, chat ID and outbound Telegram connectivity. Use the independent
channel to notify the operator. Check local metrics at both observers; a lack of
messages does not establish service health.

## Tests and Rollback

### Opt-in live delivery drill

Verified run: `artifacts/tappix-alert-drill-b8b8901d-0128-4ecd-8073-1ea5b820f98b/result.json`.
UTC timings on 2026-10-09:

- Service stopped 09:54:15; probe failure observed 09:54:31.
- Alert pending 09:54:37; firing 09:56:37; Telegram accepted FIRING 09:57:07.
- Service restarted 09:57:07; probe recovered 09:57:15; alert cleared 09:57:21.
- Telegram accepted RESOLVED 10:02:07 (the five-minute grouping interval).
- Two successful notifications, zero failed sends, no cleanup failures.
- Source configuration hashes unchanged; no labelled drill containers/networks left.

An earlier fixture startup failed because the Caddy binary's file capability was
excluded by `cap-drop=ALL`. It sent no notifications and cleaned up. The target
now retains only `NET_BIND_SERVICE`; other drill containers still drop all caps.

```sh
node infrastructure/scripts/monitoring-live-drill.mjs --send-real-telegram
```

This sends actual `TEST DRILL` FIRING and RESOLVED notifications. It creates a
UUID-labelled Docker network with a disposable HTTP service, blackbox,
Prometheus and Alertmanager, then stops/restarts ONLY that HTTP service. It uses
the existing probe rules (two-minute pending threshold) and Alertmanager routing
(30-second group wait, five-minute group interval). Scrape/evaluation intervals
are 15 seconds in the drill. Allow about 8-10 minutes for the whole run.

There are no direct alert injections or fake Telegram responses. The report
records the probe, pending/firing/recovered states and successful notification
counters. Provider acceptance does not prove the recipient read the messages;
confirm both states in Telegram. Failed delivery counters must remain zero.

Secret files must be mode 0600; the disposable containers use the invoking user's
UID/GID. Secrets are mounted read-only, not copied into generated artifacts.
Images must already be present locally (`--pull=never`). Inspection ports bind
only to loopback; no database, application volumes or existing containers are
used. Normal completion and SIGINT/SIGTERM remove only labelled drill resources.
After a machine crash or SIGKILL, inspect remaining resources with label
`tappix.qa.alert-drill` before removing them.

Results live in `artifacts/tappix-alert-drill-<uuid>/result.json`; inspect
`status`, events, delivery counters and `cleanupFailures`. Production config
hashes must remain unchanged. This local exercise does NOT validate public DNS,
TLS, failure of an entire VPS, or a separately hosted observer, and does not
leave continuous monitoring enabled.

`npm run test:monitoring` uses temporary fixtures and containers, validates the
actual configs/rules, tests sustained/brief/recovered failures and checks both
Telegram message states against a mock. It does not stop application containers.
The job also runs in CI without real secrets. Runtime state is kept in dedicated
Prometheus/Alertmanager volumes. To roll back, restore the previous config/image
and recreate monitoring services only; preserve volumes and the independent
observer. Do not silence all alerts indefinitely during a rollback.

Configuration reference: [Alertmanager](https://prometheus.io/docs/alerting/latest/configuration/).
