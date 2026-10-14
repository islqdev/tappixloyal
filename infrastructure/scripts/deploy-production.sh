#!/bin/sh
set +x
set -eu

env_file="${1:-.env.production}"
. infrastructure/scripts/release-common.sh
release_preflight deploy
[ -s infrastructure/secrets/metrics_token ] || { echo "Create chmod 600 infrastructure/secrets/metrics_token" >&2; exit 2; }
[ "$(cat infrastructure/secrets/metrics_token)" = "$METRICS_TOKEN" ] || { echo "Prometheus token file does not match METRICS_TOKEN" >&2; exit 2; }
for secret in alert_telegram_token alert_telegram_chat_id; do
  [ -s "infrastructure/secrets/$secret" ] || { echo "Missing monitoring secret: $secret; see docs/runbooks/tappix-alerts.md" >&2; exit 2; }
done

release_network_preflight
compose_checked pull
APP_ENV=production DATABASE_URL="$MIGRATION_DATABASE_URL" sh infrastructure/scripts/migrate-production.sh >/dev/null 2>&1 || failed "Migration failed; release stopped (output suppressed)"
unset MIGRATION_DATABASE_URL
compose_checked up -d --no-build --pull never alertmanager blackbox prometheus
compose_checked up -d --no-build --pull never --no-deps api web
verify_application_health
compose_checked up -d --no-build --pull never --no-deps caddy
verify_public_health
printf 'Deployed release %s at %s\n' "$current_sha" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
