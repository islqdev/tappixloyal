import { randomUUID } from "node:crypto";
import { expect, test, type Page, type Response } from "@playwright/test";
import { loginAsOwner, registerCustomer } from "./helpers/session";

const dashboardResponse = (page: Page) => page.waitForResponse(response =>
  new URL(response.url()).pathname === "/api/v1/dashboard" && response.request().method() === "GET",
);

async function assertOverview(page: Page, response: Response) {
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.success).toBe(true);
  expect(body.data.onboarding.launched).toBe(true);
  const { metrics, trend } = body.data;
  expect(Array.isArray(trend)).toBe(true);
  expect(trend.length).toBeGreaterThan(0);
  let total = 0;
  for (const day of trend) {
    expect(Number.isInteger(day.visits)).toBe(true);
    expect(day.visits).toBeGreaterThanOrEqual(0);
    total += day.visits;
  }
  expect(total).toBe(metrics.visits);
  const visits = page.locator("article.is-kpi").filter({ has: page.getByText("Посещения", { exact: true }) });
  await expect(visits.locator("strong")).toHaveText(String(total));
  const details = page.locator("details").filter({ has: page.getByText("Подробнее о бизнесе", { exact: true }) });
  if (!(await details.getAttribute("open") === "")) await page.getByText("Подробнее о бизнесе", { exact: true }).click();
  if (total > 0) {
    await expect(page.getByRole("img", { name: new RegExp(`Посещения по дням.*всего ${total},`) })).toBeVisible();
  } else {
    await expect(page.getByText("За этот период посещений нет", { exact: true })).toBeVisible();
  }
  await expect(page.getByText("Данные графика недоступны", { exact: true })).toHaveCount(0);
}

test("live overview KPI, daily series and chart agree across filters", async ({ page }) => {
  const target = new URL(process.env.E2E_BASE_URL || "http://localhost:8088");
  expect(["localhost", "127.0.0.1", "host.docker.internal"]).toContain(target.hostname);
  if (!process.env.CI) expect(target.port, "Never mutate the shared local production stack").not.toBe("8088");
  // A clean seed is not a launched business. Complete its real prerequisites
  // explicitly instead of relying on visits/settings left by preceding tests.
  await registerCustomer(page);
  const profile = await page.request.get("/api/v1/customer/me");
  expect(profile.ok()).toBe(true);
  const customerId = (await profile.json()).data.id;
  await loginAsOwner(page);
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === "tappix_csrf")?.value;
  expect(csrf).toBeTruthy();
  const headers = { "X-CSRF-Token": csrf! };
  const portal = await page.request.get("/api/v1/settings/guest-portal");
  expect(portal.ok()).toBe(true);
  const originalPortal = (await portal.json()).data;
  const branchResponse = await page.request.get("/api/v1/branches");
  expect(branchResponse.ok()).toBe(true);
  const branchId = (await branchResponse.json()).data[0]?.id;
  expect(branchId).toBeTruthy();
  try {
    const published = await page.request.patch("/api/v1/settings/guest-portal", {
      headers, data: { ...originalPortal, loyaltyMode: "stamps", stampsTarget: 6, stampReward: "E2E reward" },
    });
    expect(published.ok()).toBe(true);
    const visit = await page.request.post("/api/v1/visits", {
      headers, data: { customerId, branchId, idempotencyKey: randomUUID(), comment: "E2E overview fixture" },
    });
    expect(visit.ok()).toBe(true);
    let response = dashboardResponse(page);
    await page.reload();
    await assertOverview(page, await response);

    for (const period of ["Сегодня", "7 дней", "30 дней", "Этот месяц"]) {
      response = dashboardResponse(page);
      await page.getByRole("radio", { name: period, exact: true }).click();
      await assertOverview(page, await response);
    }

    const branches = page.getByRole("combobox", { name: "Филиал" });
    expect(await branches.locator("option").count(), "QA needs a branch to verify scoped visits").toBeGreaterThan(1);
    response = dashboardResponse(page);
    await branches.selectOption({ index: 1 });
    await assertOverview(page, await response);
  } finally {
    const restored = await page.request.patch("/api/v1/settings/guest-portal", {
      headers, data: { ...originalPortal, loyaltyMode: originalPortal.loyaltyMode || "points" },
    });
    expect(restored.ok()).toBe(true);
  }
});
