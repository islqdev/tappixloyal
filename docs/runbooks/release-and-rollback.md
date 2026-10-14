# Release and rollback

These scripts operate on an existing production Compose host. No deployment is
authorized by this audit: the provider and production domain are still unchosen.
Do not bypass the clean-worktree gate. Run commands from the repository root of a
reviewed, committed checkout after the host and release have been approved.

## Release inputs

- Retain a release record for both the candidate and the last known-good release:
  full Git commit ID, web/API repository digests, build provenance, migration
  versions, backup/restore evidence, critical-journey result, and timestamp.
- The release-images workflow produces a downloadable `release-images.json`
  artifact after its reusable CI verification and image builds. Use its registry
  `repository@sha256` references when preparing the release record. Its status
  `ci-passed-images-built-not-deployed` explicitly does not claim deployment.
  No tag, push, or workflow run was performed during this audit.
- Application images must use `repository@sha256:<64 lowercase hex characters>`.
  A tag plus digest is also immutable and accepted. Tags alone, including commit
  tags, are refused. Digests pin content; the operator must still verify that the
  images were built from the recorded commit. The scripts do not verify signatures
  or infer provenance from image labels.
- Use a trusted, shell-compatible env file, readable only by the deployment
  operator. It is sourced as shell code and must not come from an untrusted upload.
  Keep it outside Git or ignored. It must explicitly set `RELEASE_SHA`,
  `TAPPIX_WEB_IMAGE`, and `TAPPIX_API_IMAGE`; caller values cannot fill those gaps.
- Set `APP_ENV=production`, `OTP_DEV_MODE=false`, and leave `TAPPIX_SEED_DEMO` empty
  or `0`. Use real credentials and HTTPS application URLs. `APP_DOMAIN` is a DNS
  hostname without a scheme or path. The shared DSN validator requires exactly one
  `sslmode=verify-full` for runtime and migration database URLs.
- Supply `MIGRATION_DATABASE_URL` only in the deploy process environment, with
  separate credentials from the runtime role. Never put it in the runtime env
  file: Compose passes that file into the API container even after a shell unset.
  The resolved Compose gate now rejects that key in every service environment,
  including an empty value. This checks the actual resolved model, not just the
  deployment shell's variables. It does not search arbitrary mounts or images.
  Release URLs must name explicit, distinct database users and the same host,
  port and database (default port 5432 and URI escaping are normalized). Query
  overrides of identity/target are refused. Different passwords for the same user
  do not constitute separate roles. Separate pooler/direct hostnames are not
  accepted by this conservative gate and require a reviewed deployment strategy.
  Distinct usernames do not prove least privilege: inspect actual role grants,
  memberships and runtime ownership on the chosen database before launch.
- The existing metrics-token file and alert secret files must be provisioned by
  the operator. Never paste their contents or resolved Compose JSON into evidence.
  The deploy script preserves the existing token-match and monitoring checks.

Prerequisites: Git, Node.js, Docker Compose supporting JSON config and
`up --pull never`, curl, locally available release commits, registry access, and
the shared `check-production-network.mjs` checker. Serialize release operations
on the host; these scripts do not coordinate concurrent operators.
Provision `/var/lib/tappix/backup-metrics` as root-owned mode 0755 before Compose
starts; its read-only bind mount deliberately refuses automatic host-path creation.
See [backup monitoring setup](offsite-backups.md#backup-alerts).

## Deployment sequence

After approval, with migration credentials supplied through the secure process
environment:

```sh
sh infrastructure/scripts/deploy-production.sh /secure/path/current-release.env
```

The script refuses a dirty worktree or failed Git inspection before sourcing the
env file. It validates the release and requires `RELEASE_SHA` to equal HEAD. Before
any pull, migration, or container update, it resolves Compose to JSON and runs the
shared network checker. Compose failure and checker failure independently stop the
release; resolved JSON stays in process memory and is never printed or saved.

It then pulls images before running the existing migration script. The shared SQL
database preflight and forward-only migration conventions remain in that script.
After successful migrations it starts monitoring, API/web, and Caddy with builds
and implicit pulls disabled. Both API `/health` and web `/login` are checked inside
their containers, followed by HTTPS `/health` and `/login` through the public
domain. Public probes require HTTP 200, reject redirects, discard response bodies,
ignore curl user config, and have connection/request deadlines.

Failure stops the sequence with a fixed diagnostic. No automatic rollback, log
dump, Compose config dump, or database reversal occurs. A failure after migrations
or container replacement can leave a partially applied release. Inspect restricted
host diagnostics with the operator; do not attach raw logs to tickets. Earlier
forward migrations can already have committed when a later migration fails.

## Application rollback

Before confirming rollback, establish that the recorded previous application
digests work against the current schema and data. Keep current production secrets,
database location, and domain settings in the rollback env file; replace only the
application release identity with the recorded previous SHA and image digests.
Do not restore obsolete credentials from a historical env snapshot.

Once that compatibility check is approved:

```sh
CONFIRM_ROLLBACK=tappix sh infrastructure/scripts/rollback-production.sh /secure/path/previous-release.env
```

Rollback uses the same clean-worktree, release, DSN, and network gates. Its SHA must
identify a locally available commit but may differ from HEAD. It exports the
selected path as `TAPPIX_PRODUCTION_ENV_FILE` as well as passing `--env-file`, so the
API receives the selected runtime file. It pulls only API/web and replaces only
those services using `--no-deps --no-build --pull never`. Existing Caddy and
monitoring remain running. Both internal and public health checks must pass before
success is reported.

Rollback never invokes migrations, `down`, volume removal, or database restore.
If the old application is incompatible with the new schema, stop and use a
separately reviewed forward repair or restore procedure. Confirmation records the
operator's compatibility decision; it does not mechanically prove compatibility.

## Verification and evidence

Safe offline script verification, with synthetic env/secret fixtures and fake
Docker, Git, curl, sleep, and migration commands:

```sh
node --test infrastructure/scripts/deploy-production.test.mjs infrastructure/scripts/validate-production-dsn.test.mjs
```

The suite rehearses one immutable candidate release followed by a previous-digest
rollback. It checks selected env propagation, release identities, command order,
network preflight refusal, unsafe references, dirty/failed Git checks, migration
failure, API/web health failures, public errors/redirects, and suppressed secret
output. It makes no network requests and never runs Docker or a real migration.
The checker is stubbed at its stdin/exit-code boundary; its separate test suite is
owned by the network hardening work.

Application health does not prove the critical customer journey. Before promotion,
rehearse the exact candidate and previous digests against an isolated database with
the candidate schema: guest registration/access, customer code, staff lookup and
loyalty transaction, then guest balance/history and tenant isolation. Repeat after
rollback and retain sanitized results. The existing
`tests/e2e/product-happy-path.spec.ts` and release-audit workflow provide journey
coverage; do not run their fixture-writing flows against a live customer database.

The freshly built candidate's 15 isolated browser tests and 14-table restore
passed at `artifacts/tappix-launch-live-6b7c7e9a-2cf9-4bd6-a075-1874e13e6eca`.
That evidence is separate from this fake-command script rehearsal; it is not a
production deployment or proof of a real previous-image rollback. A host/registry
rollback drill with the chosen digests, current schema, DNS/TLS, and provider
network controls remains a release prerequisite. Infrastructure images remain
tagged in the shared Compose file; only the application image contract is hardened
here.

## Connection Semantics References

Checked 2026-10-09: [Compose env_file](https://docs.docker.com/reference/compose-file/services/#env_file)
populates container environments; [PostgreSQL URI parameters](https://www.postgresql.org/docs/current/libpq-connect.html#LIBPQ-CONNSTRING-URIS)
can specify connection identity and destination. Regression fixtures contain
synthetic credentials only; no real environment is captured in test output.
