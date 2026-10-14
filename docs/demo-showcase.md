# Demonstration Business

Standalone, opt-in fixture prepared for isolated `tappixpr20260928` QA PostgreSQL.
Parent approved and activated the exact local QA target below on 2026-09-30.
Production is excluded. No schema changes, migrations, container restarts or
global configuration changes were made. Future activation elsewhere requires
separate approval of the exact Docker context, endpoint and database target.

The fictional Russian-language business is **Кофейня «Тёплый двор» (демо)**,
slug `demo-teply-dvor`, tenant `de000001-0000-4000-8000-000000000001`.
It includes two branches, 12 guests, 48 visits with matching receipts/payments,
960 points backed by ledger entries and FIFO lots, three reward definitions,
and seven issued rewards: five available, one redeemed, one expired.
Nine reward transactions explain their history. Dates are relative to initial
activation and never refreshed on rerun.
Customer levels match the API: silver at 10 visits, gold at 25, VIP at 50.
The current 0-8-visit guests are all basic; rewards still unlock at five visits.

Visible demo labels appear in the company name, guest portal and histories.
Addresses are fictional. Required phone fields contain non-dialable
`Демо-контакт NN` labels. Guests have first names only: no email, birth date,
PIN, verified contact or Telegram link. Business email uses `example.invalid`.
The owner gets a separate random password; no QA membership or credentials are
reused. The historical barista is blocked with an unknown random password and
suspended membership.

No default QA seed, migrations, package scripts, API or UI changes are needed.
No provisioning invitation, notification, campaign, outbox event, integration
job or report schedule is created. Communication modules and related entitlements
are disabled. The 90-day trial uses the existing growth plan and is not renewed
on rerun. Sales appear in this demo tenant's normal analytics with `provider=demo`
and `metadata.demo=true`; never export them as real business results.

## Offline Checks

From the release worktree:

```sh
node infrastructure/scripts/seed-showcase.mjs --preview
node --test infrastructure/scripts/seed-showcase.test.mjs
```

These commands never call Docker or PostgreSQL. Tests cover approval refusals,
production guards, simulated container-label inspection, ID pinning, socket
arguments, private password creation/reuse, error redaction and the SQL table
allowlist. All 13 focused tests pass, including context/endpoint pinning and API
level-threshold parity. Approved QA execution and HTTP checks are recorded below.
Fault-injection rollback and simultaneous seed execution were not tested. The
full repository suite was not run by this task.

## Approved Activation

This is the exact parent-approved activation environment used for the final
QA rerun. No port exposure or database marker is needed. Read-only discovery
confirmed `desktop-linux` resolves to the local Unix socket shown here.

```sh
export APP_ENV=demo TAPPIX_SEED_SHOWCASE=1
export TAPPIX_DEMO_DOCKER_CONTEXT=desktop-linux
export TAPPIX_DEMO_DOCKER_HOST=unix:///Users/armatislambekov/.docker/run/docker.sock
export TAPPIX_DEMO_PROJECT=tappixpr20260928
export TAPPIX_DEMO_CONTAINER=tappixpr20260928-postgres-1
export TAPPIX_DEMO_DATABASE=tappix TAPPIX_DEMO_USER=tappix
export TAPPIX_DEMO_APP_URL=http://localhost:19088
export TAPPIX_DEMO_CREDENTIALS_FILE=/private/tmp/tappix-showcase-credentials.json
export TAPPIX_DEMO_APPROVED_TARGET="${TAPPIX_DEMO_DOCKER_CONTEXT}|${TAPPIX_DEMO_DOCKER_HOST}|${TAPPIX_DEMO_PROJECT}/${TAPPIX_DEMO_CONTAINER}/${TAPPIX_DEMO_DATABASE}@${TAPPIX_DEMO_USER}"
node infrastructure/scripts/seed-showcase.mjs --apply
```

Requires Node 18+, Docker CLI access to the approved QA context, a running
PostgreSQL Compose service with schema through migration 000052, and an active
growth plan. The container must provide the standard postgres OS user, psql,
and local Unix socket at `/var/run/postgresql:5432` with local access for the
approved database role. This follows the existing QA PostgreSQL setup. If local
authentication is unavailable, execution fails without prompting. No database
credentials are copied or extracted; no roles, grants or containers are created.

The runner requires `APP_ENV=demo`, explicit opt-in, a QA project named
`tappixprYYYYMMDD` and exact target approval. It inspects the actual container,
requiring the exact supplied Compose project label, service `postgres` and a
running state. Production names, production Compose paths and production
environment values are refused. It verifies the named Docker Desktop context's
endpoint, accepts local Unix sockets only, removes inherited Docker routing,
config and TLS variables, and passes the approved `--host` to both daemon calls.
The context and socket are part of both the approval string and the private
credential target. Execution pins the inspected immutable container ID and
clears the in-container environment so inherited libpq variables cannot redirect
the connection. SQL also checks the connected database/role and sets
tenant RLS context. Always use the runner; it owns the production guard.

Before SQL execution, a random 192-bit demo owner password is saved in the
designated file with mode 0600. Reruns reuse the file and check owner, permissions,
type and target; symlinks are refused. Keep it private and outside the repository.
The password reaches psql through stdin, is bcrypt-hashed by PostgreSQL and is
never printed or placed in process arguments. The owner email is
`owner@teply-dvor.example.invalid`; initial login uses the password in this file.
The demo owner has `must_change_password=false`: this is a private, randomly
generated 192-bit credential, not a shared/default temporary password. This
avoids requiring a password change during a demonstration. The existing login
handler currently does not enforce this flag; no authentication code is changed.

## Preservation and Acceptance

One transaction, timeouts and an advisory lock protect creation. SQL checks
visit/sale/reward counts and reconciles balances/payments before commit. Matching
tenant identity, audit marker and owner password make reruns no-ops. IDs, dates,
credentials and user edits remain untouched. Collisions, missing prerequisites
or wrong credentials abort. There are no deletes, resets, upserts or updates.
If the owner changes their password, rerunning refuses rather than resetting it.
A connection interrupted at commit may have an unknown outcome; retry using the
same approved target and credentials file. Raw SQL error output is suppressed
because PostgreSQL error context may contain the demo password.

Verified QA links:

- Business: http://localhost:19088/login; overview: http://localhost:19088/.
- Guests and histories: http://localhost:19088/customers.
- Loyalty and rewards: http://localhost:19088/loyalty.
- Public guest entry: http://localhost:19088/join/demo-teply-dvor.

The public entry is not a wallet credential: seeded guests have no OTP
destination. Do not enter real contacts or trigger messaging in the walkthrough.

## QA Evidence

Parent reported backup `/private/tmp/tappix-ui-qa-backup/tappix-20260930T154011Z.sql.gz`
restored successfully with all 79 table counts verified before activation.
The approved PostgreSQL container ID was
`b204edebd7e08bddf1dac0dfd073f6c6752451ec8df6472c8bd7b456f3e3bbed`.

- Initial activation preserved all non-demo row counts and fingerprints across
  79 tables. The initial rerun changed no fingerprints, including demo rows.
- Reviewer corrections arrived after creation. The existing credential file
  was explicitly bound to the discovered local context/socket, preserving its
  password. One guarded transaction corrected only the `level` field of five
  demo guests (codes 930001, 930002, 930003, 930004, 930010) from silver to basic.
  No tenant was deleted/reset, and no IDs, balances, histories or passwords changed.
- Other QA activity was observed between review windows; global fingerprints
  during those windows cannot establish inactivity. The final corrected rerun
  was bracketed by fresh snapshots and changed no row fingerprints in any of
  the 79 tables, including other tenants.
- Verified: 12 guests, 48 visits/sales/payments, 960 points in balances/ledger/lots,
  three reward definitions, seven rewards (5 available/1 redeemed/1 expired),
  nine reward-history rows, zero level mismatches, and no forced owner rotation.
- Demo notifications, campaign recipients, outbox events and integration jobs
  all remain zero. No marketing or invitation was sent.
- HTTP 200: login page, join page, public guest API through ports 19080 and 19088,
  owner login and authenticated dashboard. Public API and login return the demo
  tenant ID. Passwords, tokens and cookies were never printed.

`infrastructure/seeds/showcase-verify.sql` captures counts, balances and per-table
demo/non-demo fingerprints in a read-only transaction; no raw records or password
hashes are printed. Use it only with the approved pinned Docker endpoint. Owner
login updates the demo user's last-login time, so bracket seed-idempotency checks
before performing login verification. Fault-injection tests still require a
separately approved disposable database.
