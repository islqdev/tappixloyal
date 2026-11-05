# GitHub Access and Secret Review, 2026-10-20

Repository: `islqdev/tappixloyal`. Initial read-only review followed by
user-authorized local key rotation and dependency alert configuration.
No collaborator permissions or repository history were changed. No commits/pushes.
Secret values are deliberately excluded from this report.

## Finding: Development Session Key Appears in Remote History (Rotated)

An exact-value comparison found the initial local preview's `JWT_SECRET` in nine
reachable Git blob versions: historic `docker-compose.yml` and
`apps/api/cmd/server/main_test.go`. This is a known development value, not an
identified production credential. The preview runs with `APP_ENV=development`.
The current production validation would reject this value.

The pattern-based Gitleaks scan reported zero findings, but the exact-value check
caught reuse of the committed development setting. A clean pattern scan is not a
guarantee that runtime credentials are absent from Git.

The key was replaced in `tappixpr20260928` on 2026-10-20 after a verified full
backup. A separate, independently generated integration encryption key was
configured. There were zero encrypted integration credentials, zero encrypted
webhook secrets, and no queued encrypted reset-mail payloads to migrate.
Company and user authentication epochs were incremented; 1,301 Redis
session/refresh/index records were removed, without flushing other Redis data.
The business records and identity fields other than authentication epochs were
verified unchanged. A second full backup was restored successfully afterward.

Four temporary browser fixtures verified owner, employee, MFA administrator and
guest login/reload. For each role, the current access token succeeded and the
same claims signed with the old key were rejected (401). Temporary SQL fixtures
were removed. No existing valid session was available for the optional
before/after refresh probe; refresh revocation is supported here by the durable
epoch changes and removal of all refresh records, not a claimed successful
live-token replay test.

Local `.env` and private operational Compose files now use the new keys (0600,
Git-ignored). The repository Compose configuration requires explicit nonempty
signing and encryption keys instead of a shared signing fallback. CI generates
independent masked ephemeral keys for its two Compose-based jobs. Historical
development values remain in Git but no longer sign this preview's sessions.
No account takeover or unauthorized use was demonstrated. QA `:18088` was
subsequently rotated as described below; neither operation is a production
deployment.

### QA Follow-Up

QA project `tappixqa20260926` now uses separate random signing and integration
encryption keys. Its existing API image and schema version `000052` were retained;
the main preview API container was not replaced. No encrypted integration
credentials, webhook secrets or queued encrypted password-reset mail required
re-encryption. QA authentication/refresh namespaces were cleared without flushing
unrelated Redis data. Existing QA sessions must sign in again.

The completed end-to-end probe established a working access token and refresh
token before rotation, then verified both returned 401 afterward. Fresh login,
access and refresh returned 200. A separate probe confirmed that the original
historical development key cannot sign an accepted current QA token (401).
Temporary SQL fixtures were removed. Before/after snapshots of all 17 checked
business tables matched exactly. Full database-and-upload backups before and
after the completed rotation were restored in disposable containers. There were
zero active uploaded files; this is not proof of recovering existing customer
attachments from this QA data set.

Two earlier verification attempts stopped without an HTTP response on the first
request following API replacement. The rotation had already applied, but those
attempts were not counted as passes. The completed probe used a new HTTP
connection per request to avoid reusing a connection to a replaced container.

The active QA-only Compose file is
`artifacts/qa-key-rotation-20261020/final/compose.private.json` (Git-ignored,
0600). Earlier files in the parent directory are recovery evidence, not active
configuration. To recreate only QA API with its current keys:

```sh
docker compose -p tappixqa20260926 \
  -f artifacts/qa-key-rotation-20261020/final/compose.private.json \
  up -d --no-deps api
docker exec tappixqa20260926-nginx-1 nginx -s reload
```

Do not substitute the main preview `.env`, republish these private files, or
restore a retired signing key as a rollback. QA remains an older application
build; this key rotation does not certify it for production or upgrade its
session lifecycle implementation.

## Local Sensitive Files

Ignored `artifacts/`, `backups/`, and `infrastructure/secrets/` were restricted
to their owner (directories 0700, regular files 0600, existing executable files
0700); local non-example `.env` files are 0600. The permission pass changed
1,612 files and 235 directories, with no failures or foreign-owned files.
FileVault is enabled. No backup was deleted or published.

These controls do not protect against processes running as the same user or
loss of this machine. Backup archives are not individually encrypted by this
permission change, and no independent offsite destination has been configured.
Two build-context tests passed, confirming private fixtures are excluded from
the root and API Docker build contexts.

## Telegram Token

The exact current operations bot token was not found in any of the 2,818 reachable
Git objects checked, including blobs and commit objects, or the accessible
workflow logs described below. This confirms absence within that scope, not every historical
GitHub log/cache or third-party copy.

The token was previously supplied in chat and is stored in a private local
operations secret file outside Git. It has been used as authorization for
Telegram API notification delivery. Rotation remains a precaution following
disclosure in chat, not evidence that an attacker obtained it. Rotation was not
performed by this review.

## Confirmed GitHub Settings

- Repository is private; default branch `main`; GitHub Pages is not enabled.
- Owner `islqdev` has admin access. Collaborator `Alikkkhx` has write access.
  Confirm that continued access is intentional; no access was removed.
- No pending collaborator invitations, deploy keys or repository webhooks.
- No repository Actions secrets returned, published releases or current Actions
  artifacts. This is not evidence about secrets in local files or application DB.
- Actions is enabled with all actions allowed and no enforced SHA pinning.
  Default workflow token permissions are read-only; workflow PR approval is
  disabled. Workflow-specific permission overrides were not audited here.
- Safari's authenticated account settings explicitly showed 2FA disabled.
  The user deferred enrollment and requested a reminder. This remains open;
  no authentication factor or recovery code was created by the agent.
- Dependency graph and Dependabot alerts were initially off. Both were enabled
  through the repository vulnerability-alerts API after UI toggles did not persist.
  A fresh GET returned HTTP 204, confirming enabled alerts. Automatic update
  PRs/merges were not enabled. The immediate alerts listing was empty, but a
  newly enabled dependency scan may not have completed yet.
- The new ruleset page warns that rulesets will not be enforced for this private
  repository until the required account/plan change. No ineffective rule was
  created and no paid plan was purchased.

## Unconfirmed

The API token did not expose account 2FA status; the UI check above resolved that
uncertainty. Secret-scanning alerts returned 404; Dependabot alerts, branch
protection/rulesets and installed-app enumeration returned 403 during the initial
review. Those errors are not evidence of zero alerts. The UI confirmed dependency
protection states and the ruleset limitation above. OAuth applications, personal
access tokens, account audit events and previous repository visibility were not
verified.

## Evidence and Coverage

- Fresh isolated remote mirror: 38 branch refs, zero tag refs, 47 PR head/merge refs.
- Gitleaks v8.30.1, network disabled, redacted output: 129 commits scanned,
  approximately 6.19 MB, zero findings under the reviewed repository rules.
- Exact-value comparison against nonempty configured bot/signing secrets:
  2,818 reachable Git objects scanned; Telegram absent; development JWT matches
  described above. Objects not reachable through available remote refs are outside
  this coverage.
- All 229 workflow runs were enumerated. Logs for 228 runs and one older rerun
  attempt were scanned (252,692,306 bytes total), with zero pattern findings
  and no exact match for the operations bot token or former signing key.
  Run `32567490240`, cancelled on 2026-08-22, has unavailable/expired logs and
  remains unverified. This review does not recover deleted logs.
- Follow-up retrieval for all three jobs in that run also returned HTTP 404.
  Each job is cancelled with zero recorded steps and runner ID 0. This suggests
  cancellation before execution, but metadata is not a substitute for log
  contents; the log coverage gap remains explicitly open.
- After rotation, exact comparison of the new signing key, new integration key
  and current operations bot token against all 2,818 remote Git objects found
  zero matches. The same three values were absent from the 781 tracked and
  non-ignored untracked local files checked.
- After QA rotation, both current QA keys were added to the exact comparisons:
  all five current secrets were absent from the same 2,818 remote objects and
  781 tracked/non-ignored local files. This does not scan unreachable objects
  or recover unavailable remote logs.
- Verification: 4 local Compose security tests passed; deployment-security suite
  passed 182 tests with 1 optional test skipped; 4 real-browser role checks
  passed, including rejection of signatures made with the former key.
- Working-tree changes and local-only commits are not evidence of what is hosted
  remotely. This review does not publish or deploy those changes.

Private machine-readable results and the mirror are in
`artifacts/github-audit-20261020/`, excluded from Git. No secret values were printed
by the audit scripts or included in this document.
QA results, backup verification and permission/log follow-up evidence are in
`artifacts/qa-key-rotation-20261020/`; the successful rotation evidence is under
its `final/` subdirectory. These directories contain sensitive recovery
material and must not be uploaded wholesale.

## Remaining Before Launch

- Enable GitHub 2FA on the owner's own device and store recovery codes separately.
- Confirm that collaborator `Alikkkhx` should retain write access.
- Resolve enforceable protected-branch controls without making the repository
  public as a workaround. Free CI checks are not equivalent to enforced rules.
- Provision independent encrypted offsite storage and keep recovery keys outside
  the application server. Current verified backups and key files remain local.
- Rotate the chat-disclosed operations bot token through the user's Telegram
  account when ready, update the private secret and retest notification delivery.

The GitHub API operation and HTTP 204 verification are documented in
[GitHub's repository API reference](https://docs.github.com/en/rest/repos/repos#enable-vulnerability-alerts)
(checked 2026-10-20). This endpoint enables dependency alerts and the dependency
graph; it does not enable paid advanced-security products or automatic merging.
