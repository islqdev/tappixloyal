# Release Candidate Preparation, 2026-10-20

This is a release candidate, not authorization to open production registration.
No production host or independent backup repository has been provisioned.
Do not infer release readiness from a local build alone.

## Retired QA

All six containers in `tappixqa20260926` are stopped with restart policy `no`.
Container identities and data mounts were verified preserved. No container or
volume was deleted. Main preview `tappixpr20260928` on port 19088 is independent.
Private previous restart-policy metadata is in
`artifacts/release-candidate-20261020/qa-stop.json`.

Only start this older QA build for a deliberate test:

```sh
docker start tappixqa20260926-postgres-1 tappixqa20260926-redis-1 tappixqa20260926-mailpit-1
docker start tappixqa20260926-api-1 tappixqa20260926-web-1 tappixqa20260926-nginx-1
```

Wait for database/API health before use. Do not replace its configuration with
the main preview environment. Its current private API configuration is documented
in [the key review](github-access-secret-review-2026-10-20.md).
Stop these same six containers after testing. Never use `down -v` for this stack.

## External Backup Decision

The user confirmed there is no external storage account. No purchase, external
data upload, credential generation for a provider or remote repository
initialization has occurred.

First candidate: PS Cloud S3 with contractually confirmed Kazakhstan placement.
Its published documentation describes S3 compatibility, private containers and
per-user access. Pricing is usage-based for storage, requests and outbound
traffic; an exact monthly quote and an enforceable spending cap have not been
verified. Do not treat an alert or prepaid balance as proof of a hard cost cap.

Before purchase, obtain:

- Region and replica placement, including whether copies leave Kazakhstan.
- A quote for 20/50/100 GB and one complete monthly restore, with taxes and fees.
- Versioning/immutable retention support compatible with restic's lock deletion.
- Restricted writer and independent recovery credentials; account MFA.
- Grace period, access suspension and permanent deletion policy after nonpayment.
- Separate account/billing from the application host and recovery access that
  does not depend on the application domain.

Backup scheduling must remain fail-closed until the external repository works.
Use [full backup provisioning](runbooks/full-backups.md) and
[encrypted offsite setup](runbooks/offsite-backups.md). Do not impose generic
object expiry on a restic repository: shared data can be needed by later
snapshots. Remote retention requires a restic-aware, separately authorized
maintenance procedure.

Restic encrypts external backups; local bundles remain private plaintext.
Recovery credentials and the restic password must also exist outside this Mac
and outside the application server. A same-machine isolated restore is useful
testing but does not prove recovery after losing the machine.

Provider and residency references checked 2026-10-20:

- [PS Cloud object storage](https://www.ps.kz/ru/hosting/cloud-storage)
- [PS Cloud billing dimensions](https://docs.ps.kz/ru/cloud/object-storage/faq/billing-object-storage)
- [PS Cloud private container and user setup](https://docs.ps.kz/ru/cloud/object-storage/instructions/getting-started)
- [Kazakhstan government guidance on personal-data storage](https://www.gov.kz/memleket/entities/maidd/press/article/details/118745)

Placement and cross-border handling of customer backups require legal review;
encryption alone is not a determination of compliance.

## Verification Evidence

Private local test logs and machine-readable results are under
`artifacts/release-candidate-20261020/`. They must not be uploaded wholesale.
The full-backup test uses a PNG fixture with an active database reference and
checks exact restored bytes, plus refusal when active bytes are missing.
This is not a claim that actual customer attachments have been recovered.

Final release/CI status must be recorded after all security fixes and reruns,
not inferred from an earlier passing run.

Local checks completed:

- 348 frontend tests; lint, design-token/cascade checks and production build.
- API suite with isolated PostgreSQL/Redis and `-race -count=1`: 1,053 passing
  test/subtest events; the explicit opt-in analytics performance test was skipped.
- Dependency audit: npm reports zero vulnerabilities. Govulncheck reports zero
  reachable or imported-package vulnerabilities; `GO-2026-5932` affects the
  unimported `golang.org/x/crypto/openpgp` package (no fixed version).
- Deployment security suite: 194 passed, one optional real-restic integration
  skipped (restic is not installed). An earlier rollback-fixture timeout
  is retained in private logs, not counted as a pass.
- Full database-and-PNG restore passed using current migrations, including the
  legacy SQL-gzip verifier in a disposable, network-isolated container.
- Staged redacted secret scanning and exact comparison of the five current
  bot/signing/encryption values found no matches in the checked source files.
- Isolated release browser run: all 15 tests passed, with guest, employee,
  owner and MFA administrator; registration, visit, reward redemption and
  owner/platform analytics reconciled against PostgreSQL. No page errors or
  cleanup failures. Backup restore compared equal to the source snapshot.
  Successful evidence: `artifacts/tappix-launch-live-3f58064f-3be7-47e1-b390-a982cb2e86c8/`.
  Earlier runs exposed an ambiguous then mobile-hidden home-link selector;
  the test now requires the visible branded link and its `/welcome` destination.

Additional regression fixes in this candidate: consistent CSRF cookie audience,
wallet binding generations across relinks and refresh, logical file deletion
before physical cleanup, scope-specific backup retention, and coordinated
restore cleanup on interruption.

Migration `000055_file_physical_cleanup` must precede the updated API. Failed
physical deletion or failed cleanup acknowledgement continues reserving quota.
Historical tombstones are conservatively charged until deletion is confirmed;
retry the tenant-scoped DELETE after inspecting the failed cleanup. Do not
bulk-mark historical records cleaned without checking their files.

The main preview has not been upgraded to this candidate. Old preview success
does not validate these new fixes. Remote CI is a separate gate; no release tag,
production rollout or main-branch merge is authorized by this report.
