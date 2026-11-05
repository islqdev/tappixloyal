#!/bin/sh
set -eu
umask 077

backup_dir="${BACKUP_DIR:-./backups}"
database="${POSTGRES_DB:-tappix}"
username="${POSTGRES_USER:-tappix}"
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$backup_dir"
target="$backup_dir/tappix-$timestamp.sql.gz"
dump_tmp=$(mktemp "$backup_dir/.tappix-$timestamp.XXXXXX")
trap 'rm -f "$dump_tmp"' EXIT INT TERM

docker compose exec -T postgres pg_dump --clean --if-exists --no-owner --no-privileges -U "$username" "$database" > "$dump_tmp"
gzip -9 -c "$dump_tmp" > "$target"
test -s "$target"
gzip -t "$target"
if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$target" > "$target.sha256"; else sha256sum "$target" > "$target.sha256"; fi
printf '%s\n' "$target"
