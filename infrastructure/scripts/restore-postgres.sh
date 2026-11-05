#!/bin/sh
set +x
set -eu
umask 077

archive="${1:-}"
if [ -z "$archive" ] || [ ! -f "$archive" ]; then
  printf '%s\n' "Usage: CONFIRM_RESTORE=tappix $0 /exact/path/backup.sql.gz" >&2
  exit 2
fi
if [ "${CONFIRM_RESTORE:-}" != "tappix" ]; then
  printf '%s\n' "Restore replaces database objects. Set CONFIRM_RESTORE=tappix to continue." >&2
  exit 2
fi
database="${POSTGRES_DB:-tappix}"
username="${POSTGRES_USER:-tappix}"
for identifier in "$database" "$username"; do
  case "$identifier" in
    -*|*[!a-zA-Z0-9_-]*) echo 'Restore requires plain database and role names, not connection strings.' >&2; exit 2;;
  esac
done
# Keep verification and execution on the same private snapshot, even if the source
# archive is replaced. Only trusted full pg_dump --clean SQL (no --create) is supported;
# scripts with their own transaction control are not atomic restore inputs.
case "$archive" in /*) ;; *) archive="./$archive";; esac
[ -f "$archive.sha256" ] || { echo 'Backup checksum sidecar is required.' >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/tappix-restore.XXXXXXXX")
cleanup() {
  result=$?
  trap - EXIT
  rm -rf "$work" || result=1
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cp "$archive" "$work/archive.sql.gz"
cp "$archive.sha256" "$work/archive.sql.gz.sha256"
node "$(dirname "$0")/verify-restore-archive.mjs" "$work/archive.sql.gz"
# Complete decompression before any database command. A pipeline would hide
# gzip's CRC/truncation failure and could execute its partial SQL output.
if ! gzip -dc "$work/archive.sql.gz" > "$work/archive.sql" 2>/dev/null; then
  echo 'Backup gzip integrity check failed; database was not touched.' >&2
  exit 1
fi
[ -s "$work/archive.sql" ] || { echo 'Backup SQL is empty; database was not touched.' >&2; exit 1; }
printf 'Restore target database: %s\nBackup archive: %s\nBackup timestamp: %s\n' "$database" "$archive" "$(basename "$archive" | sed -n 's/^tappix-\(.*\)\.sql\.gz$/\1/p')"
if ! docker compose exec -T postgres psql -X --no-password --single-transaction \
  -v ON_ERROR_STOP=1 -U "$username" -d "$database" --file - < "$work/archive.sql" >/dev/null 2>&1; then
  echo 'PostgreSQL restore failed; no successful restore recorded.' >&2
  exit 1
fi
echo 'PostgreSQL restore completed.'
