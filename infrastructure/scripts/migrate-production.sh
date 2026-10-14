#!/bin/sh
set -eu

[ "${APP_ENV:-}" = "production" ] || { echo "APP_ENV=production is required" >&2; exit 2; }
[ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL is required" >&2; exit 2; }
node infrastructure/scripts/validate-production-dsn.mjs

psql_run() { docker run --rm -i -e DATABASE_URL postgres:17-alpine sh -c 'exec psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 "$@"' sh "$@"; }
psql_run < infrastructure/scripts/production-preflight.sql
psql_run <<'SQL'
CREATE TABLE IF NOT EXISTS schema_migrations (
  version varchar(32) PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
SQL

for file in apps/api/migrations/*.up.sql; do
  version=$(basename "$file" | cut -d_ -f1)
  applied=$(psql_run -Atc "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='$version')")
  [ "$applied" = "t" ] && continue
  echo "Applying $version: $(basename "$file")"
  { echo 'BEGIN;'; cat "$file"; printf "\nINSERT INTO schema_migrations(version) VALUES('%s');\nCOMMIT;\n" "$version"; } | psql_run
done
echo "Production migrations are up to date: $(psql_run -Atc 'SELECT max(version) FROM schema_migrations')"
