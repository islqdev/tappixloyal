# Isolated Platform Launch Live QA

This harness exercises the deployed QA image build with real Chromium, PostgreSQL,
Redis, API and web processes. It does not use the shared E2E session helper or
read any showcase credentials. No existing source, configuration, or application
files are changed by this work.

## Run

```sh
TAPPIX_LAUNCH_LIVE=isolated node infrastructure/scripts/platform-launch-live.mjs
```

Prerequisites: Docker access, installed repository Playwright dependencies and
Chromium, the named QA API/web containers, cached PostgreSQL 17, Redis 7 and nginx
1.29 images, and free loopback port 19188. Nothing is downloaded or rebuilt.
The spec is skipped before browser initialization unless explicitly opted in.
The runner refuses to operate without the exact opt-in value.

The runner inspects only image IDs and project labels of
`tappixpr20260928-api-1` and `tappixpr20260928-web-1`. It pins those immutable image
IDs for the run. A parent rebuilding QA will not change an already-started run;
rerun after the parent rebuild to verify the new image build.

## Isolation And Credentials

- A UUID-named `tappix-launch-live-*` stack has its own internal Docker network,
  RAM-backed PostgreSQL, Redis, API, web and nginx. Nginx alone also joins a
  dedicated ingress network so Docker Desktop can publish the loopback port.
  Only nginx publishes a port,
  bound to `127.0.0.1:19188`. Shared QA on 19088 and production on 8088 receive no
  application requests or database mutations.
- Repository migrations initialize only this newly created database. They may
  include historical demo data; none is copied from shared QA or production.
  The workflow company and identities are fresh, tagged `TEST`, and generated
  separately. Fixture SQL inserts records only; it seeds no guest, visit, or
  issued reward.
- Passwords, device tokens, JWT secret and MFA secret are randomly generated.
  Staff and platform accounts use reserved `example.test` addresses. The
  platform account has MFA enabled and signs in with an actual generated TOTP.
  The guest registers through the mobile UI with no OTP or outbound send.
- Backend containers have an internal network without external egress. The
  browser allows only the private origin and aborts all other requests; this is
  an outbound boundary, not API response mocking. SMTP, Telegram, WhatsApp and
  POS credentials are not supplied.
- Traces, videos and automatic screenshots are disabled. Deliberate screenshots
  cover authenticated workflow states, excluding password/MFA/QR dialogs.
  SQL and Docker failures omit command arguments and credentials from output.
- Cleanup removes only resources created by that invocation and checks their
  ownership labels. It never runs Compose down, volume prune, shared-table
  truncation, or deletion of existing QA records. Cleanup status is recorded.

## Assertions

1. At 390 x 844, register through `/join/{token}`, open the real customer card,
   reload it and verify persistence and absence of horizontal overflow.
2. Display the card QR and read its six-digit fallback code. Log in as an actual
   branch-bound employee and use that code in `/scanner`.
3. Record one valid visit through the UI and verify 20 points. A seeded reward
   rule awards a gift after the first visit; the reward itself is not seeded.
4. Look up the guest again, redeem the earned gift through the confirmation
   dialog, and reload the guest card to verify the backend balance and visits.
5. Log in as the temporary platform account using password and TOTP. Select
   the test company in `/admin`. Verify real `/api/v1/admin/activity` metrics:
   one company, guest, staff member, visit, unique visitor, registration and
   redeemed reward; zero returning visitors. Check rendered KPI values,
   company breakdown, daily-series sum, and Asia/Almaty timezone.
6. Verify guest, staff and visit directories through UI navigation and real
   `/api/v1/admin/directory` responses, including IDs, role, branch and points.
7. Independently reconcile persisted guest, valid visit, employee attribution,
   employee reward redemption and points using SELECTs scoped to the test company.

## Evidence

Each invocation writes
`artifacts/tappix-launch-live-<uuid>/manifest.json`, plus `workflow.json` once
the browser workflow begins, and deliberately captured PNGs under `browser/`.

**PASS on 2026-10-01, 13:41 Asia/Almaty (08:41 UTC).** One Playwright test passed
in 5.2 seconds. The entire disposable-stack invocation took about 14 seconds.
Run: `tappix-launch-live-5222da06-cfd9-4052-a100-83823bab5c72`.

- API image: `ded71a312370` (immutable full ID in manifest).
- Web image: `13991152dc4b` (immutable full ID in manifest).
- All 52 repository migrations applied to the fresh private database.
- Platform metrics: companies=1, guests=1, staff=1, visits=1, visitors=1,
  registrations=1, rewards=1, returning=0.
- Independent database result: guests=1, valid visits=1, visits attributed to
  the employee=1, rewards redeemed by that employee=1, customer points=20.
- No uncaught browser page errors and no attempted off-origin application
  requests were observed. Console warnings/errors are not separately asserted.
- Four screenshots were inspected: mobile card, employee visit, employee
  redemption, and company-filtered platform activity. Main workflow states are
  rendered and readable; the activity screen shows all four KPI values as 1.
- Cleanup reported no failures. A subsequent Docker inspection found no
  containers or networks with the dedicated test label.

Evidence:

- [Run manifest](../artifacts/tappix-launch-live-5222da06-cfd9-4052-a100-83823bab5c72/manifest.json)
- [Workflow and database reconciliation](../artifacts/tappix-launch-live-5222da06-cfd9-4052-a100-83823bab5c72/workflow.json)
- [Mobile card](../artifacts/tappix-launch-live-5222da06-cfd9-4052-a100-83823bab5c72/browser/platform-launch-live-isola-6678e-ard-match-platform-activity-desktop/mobile-card.png)
- [Employee visit](../artifacts/tappix-launch-live-5222da06-cfd9-4052-a100-83823bab5c72/browser/platform-launch-live-isola-6678e-ard-match-platform-activity-desktop/employee-visit.png)
- [Employee reward](../artifacts/tappix-launch-live-5222da06-cfd9-4052-a100-83823bab5c72/browser/platform-launch-live-isola-6678e-ard-match-platform-activity-desktop/employee-reward.png)
- [Platform activity](../artifacts/tappix-launch-live-5222da06-cfd9-4052-a100-83823bab5c72/browser/platform-launch-live-isola-6678e-ard-match-platform-activity-desktop/platform-activity.png)

Initial verification: runner JavaScript parses successfully. Ordinary Playwright
discovery/execution without opt-in reports one skipped test and does not start
a browser or create data. An earlier opt-out check exposed fixture initialization
before the in-test skip; moving the skip to file scope resolved it.

Two earlier setup-only attempts were blocked before browser execution: the
first lacked the migration ledger used by `/health`; the second confirmed a
healthy API but exposed Docker Desktop's inability to publish a port from an
internal-only network. The runner now creates the migration ledger following
the repository migration convention and gives only nginx an ingress network.
Both attempts cleaned up their private resources. These were harness setup
defects, not application workflow failures.

## Parent Finding

The platform header displays the hard-coded name `Армат` even when the authenticated
account is the generated `TEST Platform` user. This is visible in the activity
screenshot and in `apps/business/components/admin-portal.tsx:290`. The adjacent
`Founder · Super Admin` label is also static. Account authentication and scoped
data checks passed; this is an identity-display issue. No application fix was
made because this task owns only QA files.

## Limits

This verifies the image build that was running on QA, with fresh database state;
it does not claim direct execution against 19088 or testing of production data.
The scanner uses the real six-digit fallback path, not a physical camera or NFC
device. The one-visit reward threshold is a test fixture using the real reward
engine. Email, Telegram, WhatsApp, multi-visit timing, camera permissions and
physical device behavior are outside this workflow.
