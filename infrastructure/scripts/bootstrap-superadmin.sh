#!/bin/sh
set +x
set -eu

[ "${APP_ENV:-}" = "production" ] || { echo "Refusing bootstrap outside APP_ENV=production" >&2; exit 2; }
: "${DATABASE_URL:?DATABASE_URL is required}"
: "${BOOTSTRAP_ADMIN_EMAIL:?BOOTSTRAP_ADMIN_EMAIL is required}"
: "${BOOTSTRAP_ADMIN_PASSWORD:?BOOTSTRAP_ADMIN_PASSWORD is required}"
[ ${#BOOTSTRAP_ADMIN_PASSWORD} -ge 16 ] || { echo "Bootstrap password must contain at least 16 characters" >&2; exit 2; }
case "$BOOTSTRAP_ADMIN_PASSWORD" in Admin2026\!|Tappix2026\!|DocMed2026\!|*REQUIRED*|*changeme*) echo "Demo/placeholder password refused" >&2; exit 2;; esac
script_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
node "$script_dir/validate-production-dsn.mjs"

node "$script_dir/bootstrap-superadmin-psql.mjs" <<'SQL'
\getenv admin_email BOOTSTRAP_ADMIN_EMAIL
\getenv admin_password BOOTSTRAP_ADMIN_PASSWORD
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE role='super_admin' AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'an active superadmin already exists; bootstrap is single-use';
  END IF;
END $$;
INSERT INTO users(first_name,last_name,email,password_hash,role,status)
VALUES ('Production','Administrator',lower(:'admin_email'),crypt(:'admin_password',gen_salt('bf')),'super_admin','active');
SQL
echo "Production superadmin created. Unset BOOTSTRAP_ADMIN_PASSWORD now."
