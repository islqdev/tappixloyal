#!/bin/sh
set +x
set -eu

env_file="${1:-.env.production.rollback}"
echo "Rollback never reverses migrations automatically. Confirm the previous application version is forward-compatible with the current schema."
[ "${CONFIRM_ROLLBACK:-}" = "tappix" ] || { echo "Set CONFIRM_ROLLBACK=tappix to continue" >&2; exit 2; }
. infrastructure/scripts/release-common.sh
release_preflight rollback
unset MIGRATION_DATABASE_URL
release_network_preflight
compose_checked pull api web
compose_checked up -d --no-build --pull never --no-deps api web
verify_application_health
verify_public_health
printf 'Rolled back to release %s at %s\n' "$RELEASE_SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
