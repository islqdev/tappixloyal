#!/bin/sh
set -eu

archive="${1:-}"
if [ -z "$archive" ] || [ ! -f "$archive" ]; then
  printf '%s\n' "Usage: $0 /exact/path/backup.sql.gz" >&2
  exit 2
fi
# SQL dumps execute code: use the same disposable, network-none restore boundary
# as custom-format dumps, with a required checksum and no source-cluster access.
exec node "$(dirname "$0")/verify-production-backup.mjs" "$archive" --legacy-sql-gzip
