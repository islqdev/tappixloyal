import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

for (const theme of ["light", "dark"]) {
  test(`campaign results prioritize observed visits in ${theme}`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    const writes: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.context().addCookies([{ name: "tappix_csrf", value: "campaign-ui-fixture", url: process.env.E2E_BASE_URL || "http://localhost:19088" }]);
    await page.addInitScript(value => localStorage.setItem("tappix:theme", value), theme);
    await page.route("**/api/v1/**", async route => {
      if (route.request().method() !== "GET") writes.push(route.request().url());
      const path = new URL(route.request().url()).pathname;
      let data: unknown;
      switch (path) {
        case "/api/v1/session/context": data = { identity: { role: "company_owner", firstName: "Тест", lastName: "" }, workspaces: [{ id: "fixture", name: "Кофейня Лист", current: true, role: "company_owner", plan: "pro" }] }; break;
        case "/api/v1/auth/me": data = { role: "company_owner", firstName: "Тест", lastName: "" }; break;
        case "/api/v1/workspaces": data = [{ id: "fixture", name: "Кофейня Лист", current: true, role: "company_owner", plan: "pro" }]; break;
        case "/api/v1/system/compatibility": data = { contractVersion: 1 }; break;
        case "/api/v1/campaign-automations": data = []; break;
        case "/api/v1/campaigns/delivery-status": data = { channel: "email", mode: "external", smtpReachable: true, telegramConfigured: true }; break;
        case "/api/v1/campaigns": data = [{ id: "example", name: "Новый напиток", subject: "Попробуйте латте", channel: "telegram", segment: "all", status: "sent", audienceCount: 128, sentCount: 128, failedCount: 0, messageCost: 0, rewardCost: 0, attributionWindowDays: 7, holdoutPercent: 0, createdAt: "2026-09-20T00:00:00Z" }]; break;
        case "/api/v1/campaigns/example/analytics": data = {
          name: "Новый напиток", channel: "telegram", attributionWindowDays: 7,
          visits: { accepted: 128, guests: 19, visits: 24 },
          roi: null, roiAvailable: false, roiUnavailableReason: "Нет данных о продажах", upliftAvailable: false, upliftConfigured: false,
          delivery: { accepted: 128, delivered: 0, opened: 0, clicked: 0, openRate: 0, clickRate: 0 },
          purchases: { treatmentBuyers: 0, treatmentConversionRate: 0, treatmentRevenue: 0 }, costs: { messages: 0, rewards: 0, total: 0 },
        }; break;
        default: await route.fulfill({ status: 503, json: { success: false, error: { message: "Not part of fixture" } } }); return;
      }
      await route.fulfill({ json: { success: true, data } });
    });
    await page.goto("/campaigns");
    await page.getByRole("button", { name: "Результаты", exact: true }).click();
    const summary = page.getByRole("region", { name: "Визиты после рассылки" });
    await expect(summary.getByText("19", { exact: true })).toBeVisible();
    await expect(summary.getByText("128", { exact: true })).toBeVisible();
    await expect(summary.getByText(/не доказывает/)).toBeVisible();
    await expect(page.getByText("ЭКОНОМИКА ПОКА НЕДОСТУПНА")).not.toBeVisible();
    const header = page.locator(".campaign-analytics-sheet > header");
    const gap = (await summary.boundingBox())!.y - ((await header.boundingBox())!.y + (await header.boundingBox())!.height);
    expect(gap).toBeLessThan(45);
    expect(await summary.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const axe = await new AxeBuilder({ page }).include('[aria-label="Визиты после рассылки"]').analyze();
    expect(axe.violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`result-${theme}.png`) });
    await page.getByText("Доставка, переходы и экономика", { exact: true }).click();
    await expect(page.getByText("ЭКОНОМИКА ПОКА НЕДОСТУПНА")).toBeVisible();
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(summary).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}
