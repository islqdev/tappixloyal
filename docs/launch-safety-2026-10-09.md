# Launch Safety Checkpoint - 2026-10-09

## Scope and Owner Inputs

This is a targeted pre-launch check, not a complete security certification. All
database experiments use disposable synthetic fixtures. No production rollout,
working database changes, real customer messages or credential rotation occurred.

The owner specified a hosting budget of **10,000 KZT/month**, has no IP/TOO entity
at present, and requested a separate Telegram operations bot. Hosting provider,
domain, total budget including other services, legal operator details and approved
documents are still undecided. These are not inferred or invented. No claim about
the legal form required to launch is made here; obtain applicable legal advice.

## Confirmed Fixes

- Private company files were readable through the public file route. Downloads
  now require an active session, `files.read` and the matching company. Only
  explicitly public JPEG/PNG/WebP branding remains anonymous. PDFs stay private
  even if their old file kind says logo/asset. Missing upload kind defaults to
  document. Previously downloaded or cached copies cannot be recalled.
- Email recovery could send a code and authenticate after company deletion.
  Both the request and verification paths now reject deleted companies without
  exposing account existence in anonymous responses.
- Backup verification previously accepted an arbitrary destination DSN and used
  destructive restore flags. It now creates its own labelled, network-disabled
  PostgreSQL, accepts no destination DSN, verifies SHA-256 and checks restored
  data. Signal cleanup and malformed/corrupt input have regression coverage.
- Manual visits and bonus mutations now persist request keys, bind them to the
  original payload and replay the original result after a lost response. Bonus
  duplicate detection now runs behind the customer lock. Concurrent reward
  retries recheck history after locking the reward; PATCH type inference and
  expired reward responses are corrected. Zero-point visits no longer attempt
  invalid zero ledger entries; visit rule lookup does not starve a one-connection
  pool while holding its transaction connection.
- The staff scanner retains the same key for unchanged ambiguous retries, blocks
  synchronous double submissions, and creates a fresh key after acknowledged
  success. Its retry keys live only in component memory: reload/unmount or another
  tab loses continuity. Legacy clients without a key still rely on the existing
  time-window duplicate controls. This is not a claim of exactly-once delivery
  across every client, browser reload or integration.

## Evidence and Boundaries

- Company A owner/staff tests exercise company B customers, analytics, file
  metadata/download/delete and forged company/card selectors. They do not
  establish coverage of every API route or replace a full authorization audit.
- Multicard tests cover verified identity, cross-channel bridge denial, selected
  card balance/history and PIN-only denial. The existing application still
  enforces tenant isolation; database RLS is not wired throughout the application.
- The final browser + restore drill on freshly built API/web images passed at
  `artifacts/tappix-launch-live-d0e49ab7-164d-4e8f-aa99-2949e5b35393`.
  It created a synthetic guest, recorded a visit, redeemed a reward, reconciled
  owner/admin totals, froze the source, dumped it and compared restored row
  counts and hashes across 14 critical tables, including identity links. All
  private launch and restore containers were removed with no cleanup failures.
- Standalone restore verification proves an archive can restore and satisfy the
  checked structure/relationships. It does not compare an old archive against a
  changing live database. Only the frozen-source drill compares full row hashes.
- Consent version, both acknowledgments, purpose and acceptance timestamp are
  already recorded transactionally in the registration event. Draft documents
  still intentionally block production registration. Do not remove the gate to
  make a launch check green.

## Still Required Before Public Launch

1. Approve legal operator details, documents and their version. Keep website and
   backend document versions aligned and verify the production registration gate.
2. Choose hosting within the stated hosting budget, edge protection, origin
   firewall, private DB/Redis access and provider-level overage behavior.
3. Configure encrypted off-host backups, retention and upload-file backup; test
   recovery time at realistic size. The bounded local drill is not disaster
   recovery certification and deliberately does not restore production grants.
4. Create a separate operations bot and choose its recipient. Follow
   [the alert setup runbook](runbooks/tappix-alerts.md). Credentials are absent,
   so actual delivery and an external observer remain unverified. A direct test
   message is not a substitute for observing FIRING and RESOLVED on a staging
   outage through Prometheus and Alertmanager.
5. Configure and test real recovery email delivery with an approved budget. Paid
   SMTP/WhatsApp remain disabled by default; a successful anonymous HTTP response
   is not evidence that an email was sent.
6. Define a total spending cap. Hosting at 10,000 KZT/month is a budget decision,
   not an implemented hard stop for traffic, storage, messages or AI services.

## Verification Commands

Results: 345 frontend tests pass; both production Docker images build; Go 1.26.9
`go test -count=1 ./...` passes with dedicated tenant, loyalty, auth, email, wallet,
database-role and Redis fixtures enabled. The loyalty suite has 26 real-Postgres
scenarios. Other opt-in integration suites without their own fixtures were
skipped; this local run did not use the Go race detector (CI does).

Seven restore guard/lifecycle tests and five operations-bot helper tests pass.
ESLint reports zero errors and five pre-existing Next.js full-page navigation
warnings in authentication/workspace code. They were not suppressed or changed
as part of this task. No actual Telegram/SMTP delivery was performed.

```sh
npm run test:deployment-security
node --test infrastructure/scripts/telegram-alert-check.test.mjs
npm run test:unit
```

Real integration tests require dedicated disposable database/Redis variables
documented in the test fixtures and CI. Never point them at customer databases.
The CI browser job also invokes the private launch + restore drill using the
freshly built images; selected JSON/browser evidence is uploaded, not DB dumps.

Reference for restore isolation: [PostgreSQL pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html),
checked 2026-10-09. Dumps execute database code and must come from a trusted source.
