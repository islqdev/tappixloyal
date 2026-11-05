# Recovering after loss of hosting or a domain

Status 2026-10-20: preparation only. No production host, domain, external storage
or renewal dates are configured. Local restore tests are not off-host protection.
No software can guarantee zero loss or recover bytes that exist only on a deleted
server. Provider suspension/deletion and domain recovery terms must be checked
when selecting providers; do not assume a grace period.

## Independent recovery kit

Keep the following outside the production host and outside its billing account.
Do not store secrets or customer backups in Git, issue trackers or this checklist.

- An encrypted full database + upload snapshot, with multiple recovery points.
  A database-only dump cannot restore uploaded files. A VPS snapshot under the
  same suspended account is not an independent copy.
- A separately recoverable restic password, repository access and the original
  `INTEGRATION_ENCRYPTION_KEY`. Losing the decryption key loses access to encrypted
  integration settings even when database recovery works. Do not substitute a new
  integration key without an explicit re-encryption/reconnection procedure.
- A protected offline recovery kit on another device: encrypted snapshot, tested
  release images/source commit, backup tool image, deployment configuration,
  migration version, DNS records and recovery instructions. Protect the kit's
  decryption material separately, and test opening it on a second machine.
- Registrar, hosting, storage, source registry and MFA recovery access through an
  email/account that does not depend solely on the application domain or server.
  Verify recovery codes and MFA access, not just knowledge of account names.
- Independent monitoring and payment reminders. A cron job or Telegram sender on
  the server cannot report after that server disappears. Configure reminders at
  30, 14, 7 and 1 days before actual payment/renewal deadlines in an independent
  calendar/provider account; verify a notification on the owner's device.
- Storage deletion protection reviewed for the chosen repository: restricted
  backup credentials, separate retention-administration credentials, and tested
  versioning/immutability or append-only support where available. Merely enabling
  a provider feature is not evidence that restic retention/restore still works.

The application server must not hold the only copy of any of these items. An
external bucket which also expires unpaid is not a permanent safety net; maintain
a separately encrypted offline copy and review both accounts.

## Checklist command

`infrastructure/recovery-plan.example.json` contains only booleans and timestamps.
All entries are intentionally unknown/false. Use a protected operator record
outside the checkout for actual dates; never put passwords, tokens or private URLs
in it. A timestamp means an action actually completed, not a scheduled intention.

```sh
npm run check:recovery -- /private/operator/recovery-plan.json
```

The checker performs no network requests, payments or changes. It rejects unknown
fields, bad dates and missing state without echoing input. Its output contains
fixed check identifiers only. Exit codes: 0 = reported-ready, 1 = attention,
2 = blocked/invalid. Run it daily from an independent machine or monitor, not just
the application host, and configure that scheduler's notification and missing-run
alerts. This command alone does not send notifications or install a scheduler.

Pilot thresholds: a confirmed offsite backup no older than 36 hours, a full restore
and independent access review no older than 30 days, and renewal warnings within
14 days. Expired/unknown payment dates block readiness. All booleans are **operator
attestations**; the tool does not authenticate to a provider or verify a bucket.
Only record `lastFullRestoreAt` after a trusted external snapshot has been restored
and its application data and files checked on another machine.

Daily backups mean new changes after the last usable snapshot can be lost. They
do not promise zero data loss. Proposed pilot recovery objectives are at most
24 hours of lost changes and restoration within 4 hours; neither objective is
measured or guaranteed yet. More stringent objectives require tested continuous
PostgreSQL WAL/PITR protection plus an upload recovery policy, capacity and budget.
Continuous WAL/PITR is not implemented by the current full-backup job.

## If the server disappears

1. Stop repeated writes/retries and outgoing deliveries on surviving components.
   Preserve surviving disks, backups and logs. Do not overwrite or delete them.
2. On a clean recovery machine, obtain independent credentials and select a known
   good snapshot. Record its timestamp and expected missing time interval.
3. Run `restic check --read-data`, restore the selected snapshot into a private new
   staging directory, then use `verify-full-backup.mjs` as documented in
   [full-backups.md](full-backups.md). Check per-file hashes and database inventory.
4. Provision a NEW database and upload volume. Use the matching tested release,
   migration history and original integration decryption key. Never restore over
   the only surviving data. Keep database and Redis private; expose only the
   intended HTTPS entry point and restricted operator access.
5. Start with fresh Redis/session storage and a new JWT signing secret. Keep
   `PAID_EGRESS_ENABLED=false`; do not replay queued email, WhatsApp, webhooks,
   bonuses or external transactions blindly. A backup can precede an operation
   already delivered externally. Reconcile queue/integration state before workers
   and outbound connectivity are enabled.
6. Reconcile deletions, blocked users/companies and credential revocations that
   occurred after the snapshot. A restore rolls database state backwards too.
   Keep customer access closed until this review is done. Revoke/reissue restored
   API keys and webhook credentials if their post-snapshot revocation status is
   uncertain. Restored business data alone is not restored security state.
7. Verify registration/login/MFA, tenant boundaries, cards, visit/reward
   idempotency, file downloads and analytics on the new system. Change routing only
   after verification. Then test a NEW external backup and real failure/recovery
   notification before ending the incident.

## If the domain expires or is lost

The application database need not be deleted merely because DNS is unavailable,
but restoring data does not recover ownership of the old domain. Contact the
registrar through independently accessible credentials; do not rely on an email
address hosted only on the expired domain.

If the old domain is no longer controlled, treat its links and email as untrusted.
For a new controlled domain, review `APP_DOMAIN`, `APP_URL`, `WEB_ORIGIN`, reverse
proxy/TLS configuration, Telegram/other webhook destinations, provider callbacks,
email sender DNS and public QR links. Issue new guest links/QR materials and notify
customers through a verified channel. Old printed QR links cannot be repaired if
the old domain is owned by someone else. Do not redirect tokens or allow arbitrary
origins to preserve old links. Require fresh login and rotate signing material;
review recovery email addresses that depend on the lost domain.

## Evidence required before first clients

- One actual full off-host backup and successful restore using only independent
  credentials, keys and a tested release, with the original host unavailable.
- Measured snapshot age and recovery duration; database rows and file hashes agree.
- A real notification when the application host is unreachable, and independent
  payment reminders received by the owner. Missing monitor/backup data must alert.
- Confirmed deletion protection, account recovery and separately recoverable keys.

References checked 2026-10-20: restic documents [full repository data checks](https://restic.readthedocs.io/en/stable/045_working_with_repos.html)
and [retention/append-only precautions](https://restic.readthedocs.io/en/stable/060_forget.html).
