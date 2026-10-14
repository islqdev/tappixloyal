#!/bin/sh
set -eu

# Verification always creates its own disposable database, never a supplied DSN.
exec node "$(dirname "$0")/verify-production-backup.mjs" "$@"
