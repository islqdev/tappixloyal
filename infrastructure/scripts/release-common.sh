#!/bin/sh
# Sourced by the release entry points, invoked from the repository root.
refuse() { printf '%s\n' "$1" >&2; exit 2; }
failed() { printf '%s\n' "$1" >&2; exit 1; }

release_preflight() {
  worktree_status=$(git status --porcelain --untracked-files=all 2>/dev/null) || refuse "Cannot verify Git worktree"
  [ -z "$worktree_status" ] || refuse "Refusing release from a dirty worktree"
  current_sha=$(git rev-parse --verify HEAD 2>/dev/null) || refuse "Cannot resolve checked-out commit"
  case "$env_file" in /*|./*|../*) ;; *) env_file="./$env_file";; esac
  [ -f "$env_file" ] || refuse "Provide a trusted production release env file"
  # An incomplete rollback file must not inherit the currently deployed release.
  unset RELEASE_SHA TAPPIX_WEB_IMAGE TAPPIX_API_IMAGE
  set -a
  . "$env_file"
  set +a
  export TAPPIX_PRODUCTION_ENV_FILE="$env_file"
  node infrastructure/scripts/validate-release.mjs "$1"
  release_commit=$(git rev-parse --verify "${RELEASE_SHA}^{commit}" 2>/dev/null) || refuse "Release commit is unavailable locally"
  [ "$release_commit" = "$RELEASE_SHA" ] || refuse "RELEASE_SHA must identify a commit"
  if [ "$1" = deploy ]; then
    [ "$RELEASE_SHA" = "$current_sha" ] || refuse "RELEASE_SHA must equal the checked-out commit"
  fi
  for command in docker curl; do
    command -v "$command" >/dev/null 2>&1 || refuse "Missing release command: $command"
  done
}

compose() { docker compose --env-file "$env_file" -f docker-compose.production.yml "$@"; }
compose_checked() {
  compose "$@" >/dev/null 2>&1 || failed "Compose operation failed; release stopped (command output suppressed)"
}

release_network_preflight() {
  # POSIX sh has no pipefail: check the producer before passing secret-bearing JSON.
  resolved_config=$(compose config --format json 2>/dev/null) || refuse "Compose configuration failed; release refused"
  printf '%s' "$resolved_config" | node infrastructure/scripts/check-production-network.mjs || refuse "Production network preflight failed"
  unset resolved_config
}

verify_application_health() {
  for service in api web; do
    case "$service" in api) endpoint=http://127.0.0.1:8080/health;; web) endpoint=http://127.0.0.1:3000/login;; esac
    attempt=1
    until compose exec -T "$service" wget -q -T 5 -O /dev/null "$endpoint" >/dev/null 2>&1; do
      [ "$attempt" -lt 30 ] || failed "Application health check failed: $service (logs suppressed)"
      attempt=$((attempt + 1))
      sleep 2
    done
  done
}

verify_public_health() {
  for path in health login; do
    status=$(curl --disable --silent --fail --output /dev/null --write-out '%{http_code}' \
      --connect-timeout 5 --max-time 10 --proto '=https' "https://${APP_DOMAIN}/$path" 2>/dev/null) || failed "Public check failed: /$path"
    [ "$status" = 200 ] || failed "Public check did not return HTTP 200: /$path"
  done
}
