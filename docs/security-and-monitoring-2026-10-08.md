# Tappix Security and Monitoring: 2026-10-08

## Scope and Status

User requested Strix security testing, Jev research and outage alerts. Working
application containers/data were not attacked or stopped. The dirty Git worktree
and prior edits were preserved. No production release, commit or push was made.

Strix 1.5.3 is installed and its CLI was checked. Its old saved configuration
points at an Ollama endpoint, not the hackathon API. No saved configuration was
overwritten. The connected OpenAI Platform session fails authentication; balance
and remaining credit are unverified. The user approved a first-scan $2 limit.
No paid Strix scan has run: no usable key is currently supplied. Do not interpret
the prepared source snapshot, installed CLI or other tests as a Strix security pass.

## Prepared Strix Run

`node infrastructure/scripts/strix-audit.mjs --prepare-only` creates a private,
Git-ignored snapshot of 14 explicit authorization-related source files. It does
not copy `.env`, secrets, Git history, customer records or the whole worktree.
This snapshot is a review subset, not a buildable copy of the full application.

When the user supplies an existing API key in the private file
`infrastructure/secrets/strix_api_key` (mode 0600), run:

```sh
node infrastructure/scripts/strix-audit.mjs --run
```

The process uses an isolated Strix config, the official OpenAI API endpoint,
`openai/gpt-5.4-mini`, quick mode, 30 turns/agent and a $1.50 tool budget, leaving
headroom below the approved $2. Budget accounting is tool-side, not a guaranteed
provider hard cap; verify final provider usage. Reports/logs stay in `strix_runs/`.
Do not automatically resume or rerun because each run can incur another charge.
Source content is sent to the selected model provider as part of the requested
analysis, but application credentials are not in the snapshot. Instructions
prohibit live-host attacks and source edits; review any findings manually.

Tests cover exact snapshot allowlisting, symlink rejection and fail-closed missing
credentials/invalid arguments. No API request is made by prepare-only mode.
Reference: [Strix official quick start](https://github.com/usestrix/strix/blob/main/docs/quickstart.mdx).

## Dependency Finding

`npm audit --omit=dev --audit-level=high` fails with three high-severity affected
packages: Next.js 16.3.7, sharp 0.35.4, source-map-js (affected <=1.2.1).
This is package advisory matching, not proof of an exploitable Tappix path.
No forced dependency upgrade was applied.

Next.js is a production dependency and next/image is used. No explicit remote
image allowlist, Draft Mode, use-cache directive or dynamic metadata image route
was found in the initial source search. That narrows some advisory paths but does
not clear the cache-poisoning advisories. Sharp is part of the image pipeline;
untrusted SVG reachability still needs investigation. Source-map-js runtime
reachability is not established. Review vendor fixes, upgrade in a separate
controlled change, rebuild and rerun browser tests before public release.

Advisory references: [Next cache poisoning](https://github.com/advisories/GHSA-mcj8-r9mp-w47p),
[sharp](https://github.com/advisories/GHSA-wq5f-xc86-pv6w),
[source-map-js](https://github.com/advisories/GHSA-68fv-2mgg-jv7q).

## Alerts

Implemented Alertmanager Telegram routing with recovery messages, internal web
and readiness probes, independent-host HTTPS observer config, TLS expiry alerts
and monitoring-failure indicators. Existing dependency/error/worker rules remain.
No real bot credentials or recipient were supplied; no notification was sent to
a real person. Off-host monitoring is prepared, not deployed. See
[the operations runbook](runbooks/tappix-alerts.md) for activation and limitations.

## Jev Assessment

Jev is a typed decision model, not a replacement for a code-generating LLM. It can
choose routes or score classifications, but cannot directly replace Strix's
reasoning/tool-writing model. Installing a skill would not automatically lower
this chat's token usage. TypeSafe explicitly documents this distinction in
[Jev with coding agents](https://docs.typesafe.ai/introduction/coding-agents).

The published Jev 1.13 rate is $0.042 per million input tokens with free output;
it accepts text and structured text, not images. These are vendor terms verified
on this date, not measured Tappix savings. See [model reference](https://docs.typesafe.ai/models).
For Tappix, evaluate later for support-ticket routing using anonymized RU/KK test
cases, with a human fallback and measured quality/cost. Do not use probabilistic
output to grant access, award bonuses, or suppress critical outage alerts.
Outage detection currently needs deterministic checks, so adding Jev there would
add cost and failure modes without a demonstrated benefit. No integration added.

## Verification

- `npm run test:monitoring`: passed configuration validation, alert-rule tests,
  healthy/failing/content/redirect/TLS probe checks, and mock Telegram firing and
  recovery delivery. No real Telegram message was sent.
- `node --test infrastructure/scripts/strix-audit.test.mjs`: all three passed;
  these test the runner safeguards, not Strix vulnerability findings.
- `go test ./...` in the Go 1.26.8 container: passed. Environment-gated integration
  tests are not evidence from this command alone.
- Focused authorization tests in `docker-compose.security-test.yml`: passed with
  disposable PostgreSQL and Redis, including OTP integration tests after setting
  `OTP_TEST_REDIS`. Temporary test containers and network were removed afterward.
- Both monitoring Compose configurations validate. Production validation used
  `--env-file .env.production.example --no-env-resolution`; this checks structure,
  not real production credentials or deployability. No production deployment ran.
- Deployment shell syntax, Strix runner syntax, and `git diff --check`: passed.
- Production dependency audit: failed with the three high-severity package
  findings above. Public-release readiness is not established by passing tests.

No frontend code was changed as part of this monitoring/security setup; browser
regression tests were not run. Strix paid scanning, provider balance verification,
real Telegram delivery and off-host outage detection remain unverified.

## Predeployment Hardening Follow-up: 2026-10-09

This follow-up supersedes the dependency results above, not the unverified
monitoring/Strix items. No production deployment, key rotation or changes to the
working database were performed.

### Changes

- Root and API Docker contexts exclude nested dotenv files, secrets, backups,
  private key files, credential JSON, agent artifacts and test reports. The web
  build copies only its manifests and application source, retaining workspace
  dependencies from the clean dependency stage. Git ignores private key and
  dump/credential file patterns as well; this cannot remove already tracked data.
- Removed the development MFA-code hint from the public login form. Backend
  production validation now requires an explicit disabled OTP development mode,
  rejects unknown/padded environment names and rejects demo seed mode.
- Production migrations first run `production-preflight.sql` in a read-only
  transaction. It rejects known development/showcase company IDs and demo user
  IDs, and refuses an untracked legacy schema. RLS cannot silently hide rows from
  this check. It does not delete data or detect every possible custom test account.
- Deployment refuses test OTP/seed settings before migrations. Custom environment
  filenames are passed consistently to Compose. Database connection strings are
  expanded inside the disposable psql container, not passed as host Docker command
  arguments. Docker administrators can still inspect container environments.
- CI now runs redacted, offline Gitleaks history scanning and deployment guard
  tests. Exceptions are restricted to exact synthetic unit-test key values in one
  test file and Docker image references in two existing documents.
- Next.js and its ESLint config: 16.3.7 to 16.3.8; sharp: 0.35.4 to 0.35.5;
  source-map-js: 1.2.1 to 1.2.2. Sharp is an explicit runtime dependency to ensure
  the patched version is resolved in the workspace and standalone image.

Vendor references: [Next.js security patch](https://github.com/vercel/next.js/releases/tag/v16.3.8),
[sharp patch](https://github.com/lovell/sharp/releases/tag/v0.35.5),
[source-map-js advisory](https://github.com/advisories/GHSA-68fv-2mgg-jv7q).

### Verification

- `npm run test:deployment-security`: 7 passing tests, including actual Docker
  context filtering with synthetic secrets and read-only guards on disposable
  PostgreSQL. No production configuration is read by these tests.
- `npm run test:unit`: 321 passing tests; quiet ESLint and Docker/Next.js production
  build (including TypeScript) passed.
- Playwright `login-public-security.spec.ts`: 10 passing checks on desktop and
  320/375/390/430px mobile viewports against the new image. Public home, demo,
  privacy and login pages render without horizontal overflow; the mocked MFA
  challenge shows no development-code hint. This is not a real MFA-provider test.
- `go test ./...` passed with Go 1.26.8. Focused authorization, session revocation,
  tenant/subject binding, guest isolation, CSRF and atomic OTP tests also passed
  with a separate PostgreSQL/Redis stack. That disposable stack was removed.
- `govulncheck`: no vulnerabilities in called symbols or imported packages; one
  advisory in a required module outside the called code. This is reachability
  analysis, not proof that the entire dependency graph has no advisories.
- Gitleaks: no unallowlisted findings in 146 scanned non-merge commits; no findings
  in 2.84 MB of the newly built public assets. This is pattern-based scanning,
  not a complete security audit.
- `npm audit --omit=dev --audit-level=high`: zero findings. The standalone image
  resolves Next.js 16.3.8 and sharp 0.35.5; braces and eslint-config-next are absent.
- Compose structure (`--no-env-resolution`), shell syntax and changed-file diff
  whitespace checks passed. Real production settings remain unvalidated.

### Lint Dependency Blocker: Resolved

The five linked high-severity findings in braces -> micromatch -> fast-glob ->
@next/eslint-plugin-next -> eslint-config-next have been removed from the installed
dependency graph. They represented one underlying
[braces advisory](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm), not five
independently confirmed application exploits. This is a dependency replacement,
not a claim that upstream braces has been patched.

`packages/next-lint-glob` is a private, narrowly scoped compatibility adapter for
the `globSync(string, { onlyDirectories: true })` call in Next 16.3.8's
`getRootDirs`. It uses the already-present tinyglobby 0.2.17. Directory expansion
is explicitly disabled, absolute paths stay absolute, and directory suffixes are
normalized. See the [tinyglobby migration notes](https://superchupu.dev/tinyglobby/migration).
This is not a general-purpose implementation of fast-glob; unsupported call
shapes throw rather than silently changing behavior.

Root devDependencies pin the plugin and the local `fast-glob` alias so npm resolves
the workspace dependency consistently. A version-scoped override references that
alias using npm's [dependency-reference syntax](https://docs.npmjs.com/cli/v10/configuring-npm/package-json/#overrides).
Do not replace it with a relative file path inside the nested override: npm can
resolve that path relative to the plugin instead of the repository. Docker copies
the adapter into dependency/build stages; it is absent from the standalone runtime.

Maintenance: review or remove the adapter when upgrading the Next lint plugin.
The compatibility test intentionally fails if its reviewed version changes. Once
upstream removes or patches the vulnerable chain, remove the adapter, root aliases
and scoped override together, then re-run the full audit and lint checks. Do not
feed untrusted glob configurations to build tooling.

Follow-up verification on 2026-10-09:

- Full `npm audit --audit-level=high`: **zero findings**, including development
  dependencies. The audit threshold is unchanged and no advisory was allowlisted.
- Six `test:lint-security` checks pass both locally and in a clean Linux Docker
  build stage: directory discovery, exact adapter resolution/version, absence of
  the vulnerable packages, a bounded 10,000-level brace-pattern regression case,
  active Next/accessibility/React Hooks rules, and actual Next page discovery.
  CI now runs this suite after its existing audit gate.
- All 321 frontend tests and seven deployment-security guard tests pass.
- `npm run lint` exits successfully, with five existing navigation-style warnings
  in admin-portal, section-shell and lib/api. These are not security advisories;
  no lint rules were weakened. The Vite config-loader warning also remains.
- Clean Docker `npm ci`, production build and TypeScript checks pass. The tested
  standalone image is `tappix-local-web:lint-hardening-20261009`, containing
  Next.js 16.3.8 and sharp 0.35.5. Neither the lint plugin, adapter, fast-glob,
  micromatch nor braces resolves in that runtime.

This follow-up did not rerun the full remote CI, API/integration suite or browser
suite; their earlier results above are historical, not new verification. It does
not establish overall production readiness. The existing 19088 preview, working
database and keys were not changed. Production configuration, real monitoring
delivery and administrator bootstrap still need verification before deployment.
Start production with a clean database and fresh unique credentials, never a copy
of the current local database or dotenv file.

### New-User Release Audit: 2026-10-09

Historical findings below are followed by the technical remediation section.

**Decision: do not open public registration yet.** Dependency checks are clean,
but consent handling and published documents do not agree. This is a technical
release review, not a legal opinion or a complete penetration test. The requested
name `RUFP` could not be identified in this repository; clarification was requested.
No RUFP or paid Strix run is claimed.

Before starting the isolated browser stack, these checks passed:

- `npm audit --audit-level=high`: zero reported vulnerabilities.
- `npm run test:deployment-security`: seven checks, including Docker contexts and
  the disposable-database production guard.
- `npm run test:lint-security`: six checks.
- `npm run test:monitoring`: configuration/rules and simulated outage/recovery
  delivery checks. Telegram delivery was mocked, not sent to a real recipient.
- Current API and web Docker images were built for this audit.

#### Findings, In Priority Order

1. **P1: consent evidence and documents are inconsistent.**
   `apps/business/lib/legal-documents.ts:77` promises two separate acknowledgments
   and server-side validation/storage of the document version; line 81 promises
   production registration is disabled for the draft. The actual registration
   form has one checkbox with no links to these documents
   (`apps/business/components/customer-portal.tsx:23`). The API accepts only a
   boolean consent (`apps/api/internal/httpapi/portals.go:25`) and records only
   `deviceId` and `channel` in the registration event (line 113). SQL inspection
   after an actual registration confirmed those properties, with no legal version.
   No draft-version production gate was found in that handler. Production mode
   was not exercised by this browser run, so the gate observation is code review,
   not a production-runtime exploit demonstration.
   Before real registrations: approve and publish the actual operator/contact and
   processing terms, link them beside the checkbox, validate the current version
   on the server, and persist version, purpose, company and acceptance timestamp
   transactionally. Keep draft registrations disabled in production until ready.

2. **P2: the main domain is a dead end for a first-time business visitor.**
   A fresh session at `/` ends at `/login` on both desktop and mobile, with no
   links to the landing page or connection request. Root is protected by
   `apps/business/proxy.ts:3`; the login logo is not a home link in
   `apps/business/components/business-login.tsx`.
   Send anonymous root visitors to `/welcome`, preserve the signed-in dashboard,
   and add an explicit home/connection path from login. This is navigation loss,
   not an authentication bypass.

3. **P2: three owner pages overflow on a 390px phone.**
   Measured document overflow: `/devices` 268px, `/settings` 51px, `/files` 68px.
   Reproduced in consecutive runs; screenshots confirm the file form is clipped.
   Review `components/nfc-qr-manager.tsx`, `components/mvp-settings-page.tsx`,
   `components/extensions-pages.tsx:21`, `app/mvp-settings.css`, and
   `app/files.css:1` under `apps/business`. Constrain grid children and file
   inputs; contain wide tables locally rather than hiding body overflow. Recheck
   populated rows, forms and dialogs at 360/390/430px after fixing.

4. **P2: guest-login instructions fail the contrast check.**
   `/customer`, light theme, both 1440px and 390px: `.auth-hint` is 11px text,
   `#a5a5b0` on white, measured contrast 2.43:1 versus the axe threshold 4.5:1.
   Source: `apps/business/app/premium-wallet.css:2`. Use a theme-aware text token
   and test both themes; do not suppress the accessibility assertion.

5. **P2 hardening gap: production proxy omits CSP and Permissions-Policy.**
   `infrastructure/caddy/Caddyfile:7` sets several other security headers, but
   these two are absent from browser-observed responses through that Caddyfile.
   This does not establish an XSS vulnerability. Add and test a policy compatible
   with Next, QR/camera and required integrations. Do not blindly copy the local
   nginx camera-denial policy into production: the scanner needs camera access.

6. **P3: an invalid guest invitation leaves no recovery action.**
   `/join/invalid-audit-token` renders only an error sentence, with no retry,
   existing-card login or home link. See
   `apps/business/components/customer-portal.tsx:14`. Add a clear recovery route
   while keeping expired/invalid invitations inaccessible.

#### Browser Evidence And Limits

Final run: `artifacts/tappix-launch-live-0f0ab528-d207-48be-b154-ba7f03dade6f/`.
The manifest is authoritative for image IDs and overall status. Nine tests ran:
**seven passed, two failed** on the reproducible overflow/contrast assertions.
`workflow.json` records the completed business flow as passed; that field does
not override the failed overall release audit in `manifest.json`.

- Fresh public sessions visited 14 routes at 1440px and 390px: 28 observations.
  An authenticated owner visited 26 routes at both widths: 52 observations.
  These are 80 route/viewport observations, not 80 unique pages or an exhaustive
  test of every control. Optional modules were intentionally limited by the test
  subscription; their access-denied states are not reported as vulnerabilities.
- Actual isolated API/DB flow passed: mobile registration, persistent guest card
  and QR, employee lookup by guest code, visit, earned reward redemption, platform
  administrator MFA, company-filtered guest/staff/visit directories and matching
  UI/API/SQL totals: one guest, one visit, one reward, 20 points. The live fixture
  uses a one-visit reward; the separate browser-only demo tests six visits.
- Four protected API endpoints rejected anonymous requests with 401/403. Five
  protected page paths led to login. Invalid login showed an error; password
  recovery returned the generic response without revealing account existence.
  This does not verify recovery-email delivery or every authorization boundary.
- Marketing navigation, collapsed details, demo reset, Kazakh locale and light/
  dark marketing checks passed. No page JavaScript exceptions were recorded;
  the owner sweep recorded no HTTP 5xx responses.
- Caddy used the production Caddyfile with a local HTTP address override. The API
  used `APP_ENV=development`, OTP development mode off, and no provider secrets.
  Full production environment validation, TLS/secure cookies, physical camera/NFC,
  real SMTP/Telegram, payments, cross-tenant adversarial testing, load testing and
  actual off-host outage alerts remain outside this run.
- All test mutations used a unique synthetic company in a fresh tmpfs PostgreSQL
  instance with 52 migrations. The runner removed its containers and network;
  `cleanupFailures` is empty. Existing preview stacks, working databases, keys
  and public deployment were not changed.

Reproduce with freshly built audit images:

```sh
TAPPIX_LAUNCH_LIVE=isolated \
TAPPIX_LAUNCH_AUDIT=1 \
TAPPIX_LAUNCH_API_IMAGE=tappix-local-api:release-audit-20261009 \
TAPPIX_LAUNCH_WEB_IMAGE=tappix-local-web:release-audit-20261009 \
node infrastructure/scripts/platform-launch-live.mjs
```

Only the audit runner, browser tests and this report changed in this pass. The
application defects above are still open; assertions were not weakened to make
the audit green.

### Technical Remediation: 2026-10-09

The reviewed technical fixes are implemented. Public registration is still NOT
launch-ready: the operator identity, actual processing/storage terms, contacts
and approved documents must be supplied and reviewed before replacing the draft.
No placeholder identity or claim of legal approval was invented.

- Registration now requires `consent`, `termsAccepted` and the exact
  `legalVersion`. Missing acknowledgments return 422, stale/missing version 409.
  The form has two unchecked required checkboxes with links to terms, consent
  and privacy. The registration event records the document version, both
  acknowledgments, server acceptance timestamp and `loyalty_membership` purpose
  in the same transaction as the new card. Company/customer/source remain scoped
  by the existing event record. This is not marketing consent.
- `APP_ENV=production` rejects registration while the version is a draft (503,
  before database access). Public portal metadata disables the form visibly;
  existing-card login remains accessible. The current version is deliberately
  still `2026-09-14-draft-1`. A version-sync test protects the Go/web constants.
  Do not bypass this gate with development mode to launch publicly.
- Anonymous `/` now redirects to `/welcome`; signed-in business users retain
  their dashboard. Login includes home and connection links. Public route
  prefixes now respect path boundaries, so `/customers` is not accidentally
  treated as `/customer`. The proxy matcher also includes `/api-keys`, previously
  excluded by the overly broad `api` prefix exception.
- NFC/device grids, settings controls and file inputs can shrink to mobile
  widths. Hidden brand-upload inputs are positioned inside their labels, not
  across the document. No body overflow-hiding workaround was added.
- Guest-login hints inherit the theme's readable foreground. Invalid invitations
  stop the spinner and offer retry, existing-card login and home navigation.
- Next generates a fresh script nonce for each request, overwrites inbound nonce
  headers, forwards the CSP to rendering and sends it to the browser. Production
  scripts do not allow `unsafe-inline` or `unsafe-eval`. Styles still allow inline
  declarations for the existing UI; image sources allow HTTPS/data/blob for card
  branding. Connections remain same-origin outside development. New external
  browser integrations need an explicit policy review.
- Caddy sets `Permissions-Policy: camera=(self), microphone=(), geolocation=()`
  and a restrictive fallback CSP only when upstream supplies none. The Next
  document policy is not overwritten. Physical camera hardware is not tested.

Rendering tradeoff: nonce-bearing documents use dynamic rendering via
`connection()` and private/no-store responses instead of static HTML caching.
This follows the [Next CSP guide](https://nextjs.org/docs/app/guides/content-security-policy).
Caddy's conditional default header follows its
[header documentation](https://caddyserver.com/docs/caddyfile/directives/header).
Reassess caching deliberately before placing HTML behind a CDN; never cache and
reuse a per-request nonce across visitors.

Preview of the public pages and browser-only demo is available on loopback at
`http://127.0.0.1:19189/welcome` (container `tappix-public-preview-19189`). It has
no API/database connection and is not a business-login environment. Existing
19088/8088 stacks were not replaced. Full business flows use the disposable audit
stack instead, with synthetic records only.

#### Verification After Remediation

- Final isolated run: `artifacts/tappix-launch-live-568790c2-3060-44ea-ac69-fbd7958e8bde`.
  All 10 Playwright tests passed. The manifest records 52 migrations applied to
  the disposable database and no cleanup failures.
- 58 owner-route/viewport observations and 28 public observations passed with
  no horizontal overflow or captured page errors. Owner checks include 360,
  390, 430 and 1440 px; the two extra mobile widths target devices/settings/files.
  Screenshots of those corrected pages were also inspected visually.
- Real API/database flow passed: guest registration, employee visit, reward and
  matching platform metrics. The database registration event contains both
  acknowledgments, the exact document version, purpose and acceptance time.
- Production web rendering through Caddy passed nonce/header assertions and
  blocked a parser-inserted untrusted inline script while the app remained usable.
  The disposable API uses development mode for synthetic registrations; the
  production draft-registration denial is covered separately by Go tests.
- 328 frontend unit tests and 7 deployment-security tests passed. API tests
  passed; database-dependent Go tests without `TEST_DATABASE_URL` were skipped,
  not counted as integration coverage. Production web/API image builds passed.
- Dependency audit found no reported npm vulnerabilities. Lint has zero errors
  and five pre-existing navigation warnings. Design cascade/token checks passed.
- This is targeted remediation and regression testing, not a complete security
  audit or production/TLS certification. External Telegram/email delivery,
  physical camera/NFC devices and real production alerts were not exercised.
  Approval and publication of actual legal documents remain a launch blocker.
