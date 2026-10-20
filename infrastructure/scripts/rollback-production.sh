#!/bin/sh
set +x
set -eu

env_file="${1:-.env.production.rollback}"
echo "Rollback never reverses migrations automatically. Confirm the previous application version is forward-compatible with the current schema."
[ "${CONFIRM_ROLLBACK:-}" = "tappix" ] || { echo "Set CONFIRM_ROLLBACK=tappix to continue" >&2; exit 2; }
. infrastructure/scripts/release-common.sh
release_preflight rollback
# Old validators ignore auth_epoch and could revive unindexed legacy sessions.
git cat-file -e "${RELEASE_SHA}:apps/api/migrations/000053_auth_epoch.up.sql" 2>/dev/null || refuse "Rollback target predates durable MFA session revocation; deploy a compatible patched release"
git cat-file -e "${RELEASE_SHA}:apps/api/migrations/000054_company_auth_epoch.up.sql" 2>/dev/null || refuse "Rollback target predates durable company session revocation; deploy a compatible patched release"
unset MIGRATION_DATABASE_URL
release_network_preflight
compose_checked pull api web
compose_checked up -d --no-build --pull never --no-deps api web
verify_application_health
verify_public_health
printf 'Rolled back to release %s at %s\n' "$RELEASE_SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
