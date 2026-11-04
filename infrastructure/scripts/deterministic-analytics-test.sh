#!/bin/sh
set -eu
[ "${TAPPIX_TEST_ENV:-}" = "1" ] || { echo "TAPPIX_TEST_ENV=1 is required" >&2; exit 2; }
[ "${APP_ENV:-development}" != "production" ] || { echo "Refusing analytics fixtures in production" >&2; exit 2; }
company=91000000-0000-0000-0000-000000000001
owner=93000000-0000-0000-0000-000000000001
customer=94000000-0000-0000-0000-000000000001
branch_a=92000000-0000-0000-0000-000000000001
branch_b=92000000-0000-0000-0000-000000000002
existing=$(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-tappix}" -d "${POSTGRES_DB:-tappix}" -Atqc "SELECT 1 FROM companies WHERE id='$company'")
[ -z "$existing" ] || { echo "Refusing to overwrite existing analytics fixture" >&2; exit 2; }
# Claim the fixture without ON CONFLICT, so a concurrent run cannot share it.
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-tappix}" -d "${POSTGRES_DB:-tappix}" -c "INSERT INTO companies(id,name,slug,status) VALUES('$company','Stage 3 Analytics','stage3-analytics','active')" >/dev/null
cookie_file=$(mktemp)
cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  rm -f "$cookie_file"
  if ! docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-tappix}" -d "${POSTGRES_DB:-tappix}" <<SQL >/dev/null
BEGIN;
DELETE FROM audit_logs WHERE company_id='$company';
DELETE FROM analytics_daily_facts WHERE company_id='$company';
DELETE FROM analytics_customer_features WHERE company_id='$company';
DELETE FROM visits WHERE company_id='$company';
DELETE FROM company_memberships WHERE company_id='$company';
DELETE FROM subscriptions WHERE company_id='$company';
DELETE FROM customers WHERE company_id='$company';
DELETE FROM users WHERE company_id='$company';
DELETE FROM branches WHERE company_id='$company';
DELETE FROM companies WHERE id='$company';
COMMIT;
SQL
  then
    echo "Analytics fixture cleanup failed; inspect the isolated test database" >&2
    exit 1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-tappix}" -d "${POSTGRES_DB:-tappix}" <<SQL >/dev/null
BEGIN;
INSERT INTO branches(id,company_id,name,address) VALUES('$branch_a','$company','Branch A','Test A'),('$branch_b','$company','Branch B','Test B');
INSERT INTO users(id,company_id,first_name,email,password_hash,role,status) VALUES('$owner','$company','Stage3','stage3.analytics@example.test',crypt('Stage3Analytics2026!',gen_salt('bf')),'company_owner','active');
INSERT INTO company_memberships(company_id,user_id,role,status) VALUES('$company','$owner','owner','active');
INSERT INTO subscriptions(company_id,plan_code,status,amount,billing_period,current_period_ends_at) VALUES('$company','pro','active',24990,'monthly',now()+interval '30 days');
INSERT INTO customers(id,company_id,first_name,phone,total_visits) VALUES('$customer','$company','Known dataset','+77000000999',220);
INSERT INTO visits(company_id,branch_id,customer_id,points_added,created_at) SELECT '$company',CASE WHEN n<=70 THEN '$branch_a'::uuid ELSE '$branch_b'::uuid END,'$customer',0,now()-interval '5 days'+n*interval '1 minute' FROM generate_series(1,120) n;
INSERT INTO visits(company_id,branch_id,customer_id,points_added,created_at) SELECT '$company',CASE WHEN n<=60 THEN '$branch_a'::uuid ELSE '$branch_b'::uuid END,'$customer',0,now()-interval '35 days'+n*interval '1 minute' FROM generate_series(1,100) n;
COMMIT;
SQL
api_url="${API_URL:-http://localhost:8080/api/v1}"
login=$(curl -fsS -c "$cookie_file" -X POST "$api_url/auth/login" -H 'Content-Type: application/json' -d '{"email":"stage3.analytics@example.test","password":"Stage3Analytics2026!"}')
printf '%s' "$login" | jq -e '.success == true and (.data | has("accessToken") | not) and (.data | has("refreshToken") | not)' >/dev/null
token=$(awk '$6 == "tappix_access" { print $7 }' "$cookie_file")
test -n "$token"
all=$(curl -fsS -H "Authorization: Bearer $token" "$api_url/dashboard?period=30d")
a=$(curl -fsS -H "Authorization: Bearer $token" "$api_url/dashboard?period=30d&branch=$branch_a")
b=$(curl -fsS -H "Authorization: Bearer $token" "$api_url/dashboard?period=30d&branch=$branch_b")
printf '%s' "$all" | jq -e '.data.metrics.visits==120 and .data.previous.visits==100' >/dev/null
printf '%s' "$a" | jq -e '.data.metrics.visits==70 and .data.previous.visits==60' >/dev/null
printf '%s' "$b" | jq -e '.data.metrics.visits==50 and .data.previous.visits==40' >/dev/null
echo "Deterministic analytics: all 120/100, Branch A 70/60, Branch B 50/40 — PASS"
