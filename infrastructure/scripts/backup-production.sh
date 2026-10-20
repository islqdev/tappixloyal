#!/bin/sh
set +x
set -eu

[ "${APP_ENV:-}" = "production" ] || { echo "APP_ENV=production is required" >&2; exit 2; }
: "${DATABASE_URL:?DATABASE_URL is required}"
backup_dir="${BACKUP_DIR:-/var/backups/tappix}"
retention_days="${BACKUP_RETENTION_DAYS:-14}"
scope="${BACKUP_SCOPE:-database}"
case "$scope" in database|full) ;; *) echo 'Invalid BACKUP_SCOPE' >&2; exit 2;; esac
case "${BACKUP_REQUIRE_OFFSITE:-false}" in true|false) ;; *) echo 'Invalid BACKUP_REQUIRE_OFFSITE' >&2; exit 2;; esac
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
case "$retention_days" in ''|*[!0-9]*) echo 'Invalid backup retention days' >&2; exit 2;; esac
umask 077
invalid_backup_dir() {
  echo 'Invalid BACKUP_DIR: use an absolute dedicated tappix-backups or backups/tappix directory with an existing parent' >&2
  exit 2
}
case "$backup_dir" in /*) ;; *) invalid_backup_dir;; esac
# Resolve aliases before any mutation. Only the dedicated leaf may be created.
if [ -d "$backup_dir" ]; then
  backup_dir=$(CDPATH= cd "$backup_dir" 2>/dev/null && pwd -P) || invalid_backup_dir
else
  backup_parent=$(CDPATH= cd "$(dirname "$backup_dir")" 2>/dev/null && pwd -P) || invalid_backup_dir
  backup_dir="$backup_parent/$(basename "$backup_dir")"
fi
case "$backup_dir" in
  /etc|/etc/*|/usr|/usr/*|/bin|/bin/*|/sbin|/sbin/*|/lib|/lib/*|/lib64|/lib64/*|\
  /dev|/dev/*|/proc|/proc/*|/sys|/sys/*|/run|/run/*|/boot|/boot/*|\
  /System|/System/*|/Library|/Library/*|/Applications|/Applications/*|\
  /private/etc|/private/etc/*|/private/var/run|/private/var/run/*) invalid_backup_dir;;
esac
case "$backup_dir" in /*/*) ;; *) invalid_backup_dir;; esac
case "$backup_dir" in */tappix-backups|*/backups/tappix) ;; *) invalid_backup_dir;; esac
mkdir -p "$backup_dir"
chmod 0700 "$backup_dir"
lock="$backup_dir/.backup-production.lock"
mkdir "$lock" 2>/dev/null || { echo 'Backup already running or stale lock requires operator review' >&2; exit 1; }
work=''
status_script="$(dirname "$0")/backup-status.mjs"
status_started=0
offsite_state=disabled
cleanup() {
  result=$?
  trap - EXIT
  [ -z "$work" ] || rm -rf "$work" || result=1
  if [ "$status_started" = 1 ]; then
    event=failure
    status_offsite=disabled
    if [ "$result" = 0 ]; then
      event=success
      status_offsite=$offsite_state
    fi
    node "$status_script" "$BACKUP_METRICS_DIR" "$event" "$status_offsite" || result=1
  fi
  rmdir "$lock" || result=1
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [ -n "${BACKUP_METRICS_DIR:-}" ]; then
  node "$status_script" "$BACKUP_METRICS_DIR" start
  status_started=1
fi
offsite_script="$(dirname "$0")/backup-offsite.mjs"
if [ -n "${BACKUP_OFFSITE_ENV_FILE:-}" ]; then
  offsite_state=$(node "$offsite_script" check "$BACKUP_OFFSITE_ENV_FILE")
  case "$offsite_state" in enabled|disabled) ;; *) echo 'Invalid offsite preflight result' >&2; exit 1;; esac
fi
if [ "${BACKUP_REQUIRE_OFFSITE:-false}" = true ] && [ "$offsite_state" != enabled ]; then
  echo 'External storage is required; local-only success is not allowed' >&2
  exit 1
fi
work=$(mktemp -d "$backup_dir/.tappix-work-XXXXXXXX")
extension=dump
[ "$scope" != full ] || extension=tar
target="$backup_dir/tappix-$timestamp-${work##*-}.$extension"
# Parse the URI into libpq environment variables; never put credentials in argv.
dump() {
  if [ "$scope" = full ]; then node "$offsite_script" bundle "$work"; else node "$offsite_script" dump; fi
}
if ! dump > "$work/archive" 2>/dev/null; then
  echo 'PostgreSQL dump or full bundle failed; no backup success recorded' >&2
  exit 1
fi
test -s "$work/archive" || { echo 'PostgreSQL dump was empty' >&2; exit 1; }
mv "$work/archive" "$target"
chmod 0600 "$target"
if command -v sha256sum >/dev/null 2>&1; then sha256sum "$target" > "$work/checksum"; else shasum -a 256 "$target" > "$work/checksum"; fi
mv "$work/checksum" "$target.sha256"
chmod 0600 "$target.sha256"
if [ "$offsite_state" = enabled ]; then
  node "$offsite_script" upload "$BACKUP_OFFSITE_ENV_FILE" "$target"
fi
# Successful backups replace only their own scope; database-only runs must not
# age out full recovery points. Always retain the newly completed archive.
# Prune immediate entries so retention cannot descend into another job's files.
find "$backup_dir" ! -path "$backup_dir" -prune -type f \
  ! -path "$target" ! -path "$target.sha256" \
  \( -name "tappix-*.$extension" -o -name "tappix-*.$extension.sha256" \) -mtime "+$retention_days" -exec rm {} +
printf '%s\n' "$target"
