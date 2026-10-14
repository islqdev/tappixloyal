// Capture real business pages in CI and locally. Pixel comparisons are manual
// and require before/after captures from the same platform.
//
//   SHOT_DIR=shots-before npx playwright test tests/e2e/visual-baseline.spec.ts
//   …make the change, rebuild the web container…
//   SHOT_DIR=shots-after  npx playwright test tests/e2e/visual-baseline.spec.ts
//   node tests/e2e/compare-shots.js
//
// A change that only removes unreachable CSS should leave every file identical.
import { test } from "@playwright/test";
import { openSettledPage, ownerStorageState } from "./helpers/business-page";

const routes = [
  "/", "/customers", "/scanner", "/loyalty", "/referrals", "/campaigns",
  "/analytics", "/reports", "/integrations", "/risk-center", "/employees",
  "/settings", "/branches", "/devices", "/bookings", "/notifications",
  "/reviews", "/website", "/files", "/api-keys", "/audit", "/modules",
  "/subscription", "/onboarding",
];

const dir = process.env.SHOT_DIR ?? "shots";

test("capture guest entry", async ({ page }, testInfo) => {
  await openSettledPage(page, "/customer", "main");
  await page.screenshot({ path: `${dir}/${testInfo.project.name}/_customer.png`, fullPage: true });
});

test.describe("business screenshots", () => {
  let ownerState: Awaited<ReturnType<typeof ownerStorageState>>;
  test.beforeAll(async ({ browser, baseURL }) => { ownerState = await ownerStorageState(browser, baseURL); });
  test.use({ storageState: async ({}, use) => { await use(ownerState); } });
  for (const route of routes) {
    test(`capture ${route}`, async ({ page }, testInfo) => {
      await openSettledPage(page, route);
      await page.screenshot({ path: `${dir}/${testInfo.project.name}/${route.replace(/\//g, "_") || "_root"}.png`, fullPage: true });
    });
  }
});
