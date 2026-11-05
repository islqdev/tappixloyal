import { expect, test } from "@playwright/test";

for (const timezoneId of ["America/Los_Angeles", "Asia/Almaty"]) {
  test.describe(`overview calendar days in ${timezoneId}`, () => {
    test.use({ timezoneId });

    test("axis and peak labels retain the backend calendar day", async ({ page }, testInfo) => {
      let peakDate = "2026-09-30T00:00:00Z";
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.context().addCookies([{ name: "tappix_access", value: "overview-date-test", url: testInfo.project.use.baseURL! }]);
      await page.route("**/api/v1/**", async route => {
        const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "");
        const fixtures: Record<string, unknown> = {
          "/session/context": { identity: { role: "company_owner", firstName: "Test" }, workspaces: [] },
          "/auth/me": { role: "company_owner", firstName: "Test" },
          "/workspaces": [],
          "/branches": [],
          "/system/compatibility": { contractVersion: 1 },
          "/dashboard": {
            period: { label: "30 дней", from: "2026-09-01T00:00:00Z", to: "2026-10-01T00:00:00Z" },
            metrics: { visits: 8, customers: 0, returning: 0, rewards: 0 },
            previous: { visits: 0, customers: 0, returning: 0, rewards: 0 },
            loyalty: { repeatRate: 0, redemptionRate: 0, closeToReward: 0, averageVisits: 0 },
            trend: [
              { date: "2026-09-29T00:00:00Z", visits: 2 },
              { date: peakDate, visits: 6 },
            ],
            customers: 1,
            onboarding: { program: true, reward: true, device: true, testCustomer: true, launched: true },
          },
        };
        await route.fulfill({ json: { success: true, data: fixtures[path] ?? {} } });
      });

      for (const date of ["2026-09-30T00:00:00Z", "2026-09-30"]) {
        peakDate = date;
        await page.goto("/");
        await page.getByText("Подробнее о бизнесе", { exact: true }).click();
        const activity = page.locator("section.is-hero");
        await expect(activity.getByRole("heading", { name: "Посещения по дням" })).toBeVisible();
        await expect(activity.locator("header p")).toHaveText("30 дней");
        await expect(activity.getByRole("img")).toHaveAccessibleName("Посещения по дням за период «30 дней»: всего 8, пик 6 — 30 сент..");
        await expect(activity.locator(".apple-columns-axis span")).toHaveText(["29 сент.", "30 сент."]);
        await expect(activity.locator("footer")).toContainText("Пик 6 — 30 сент.");
        await expect(activity.locator("footer")).toContainText("Всего 8");
        await expect(page.locator("article.is-kpi").filter({ has: page.getByText("Посещения", { exact: true }) }).locator("strong")).toHaveText("8");
      }
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      const screenshot = testInfo.outputPath("calendar-labels.png");
      await page.screenshot({ path: screenshot, fullPage: true });
      await testInfo.attach("calendar-labels", { path: screenshot, contentType: "image/png" });
      expect(errors).toEqual([]);
    });
  });
}

test("overview graph follows the selected period and branch", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let state: "ready" | "unavailable" | "zero" | "error" = "ready";
  const fixtures: Record<string, unknown> = {
    "/session/context": { identity: { role: "company_owner", firstName: "Test" }, workspaces: [] },
    "/auth/me": { role: "company_owner", firstName: "Test" },
    "/workspaces": [],
    "/branches": [{ id: "b1", name: "Branch A" }],
    "/system/compatibility": { contractVersion: 1 },
  };
  await page.context().addCookies([{ name: "tappix_access", value: "overview-test", url: testInfo.project.use.baseURL! }]);
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (path !== "/dashboard") {
      await route.fulfill({ json: { success: true, data: fixtures[path] ?? {} } });
      return;
    }
    if (state === "error") {
      await route.fulfill({ status: 500, json: { success: false, error: { code: "DATABASE_ERROR", message: "Не удалось загрузить обзор" } } });
      return;
    }
    const period = url.searchParams.get("period");
    const days = period === "today" ? 1 : period === "7d" ? 7 : 30;
    const visitsPerDay = state === "zero" ? 0 : url.searchParams.get("branch") ? 1 : 2;
    const trend = Array.from({ length: days }, (_, i) => ({ date: `2026-09-${String(i + 1).padStart(2, "0")}`, visits: visitsPerDay, customers: 0, returning: 0, rewards: 0 }));
    await route.fulfill({ json: { success: true, data: {
      period: { label: period === "today" ? "Сегодня" : `${days} дней`, from: "2026-09-01", to: "2026-10-01" },
      metrics: { visits: days * visitsPerDay, customers: 0, returning: 0, rewards: 0 },
      previous: { visits: 0, customers: 0, returning: 0, rewards: 0 },
      loyalty: { repeatRate: 0, redemptionRate: 0, closeToReward: 0, averageVisits: 0 },
      trend: state === "unavailable" ? [] : trend,
      customers: 1,
      onboarding: { program: true, reward: true, device: true, testCustomer: true, launched: true },
    } } });
  });
  await page.goto("/");
  const details = page.locator("details").filter({ has: page.getByText("Подробнее о бизнесе", { exact: true }) });
  await expect(details).not.toHaveAttribute("open", "");
  await expect(page.getByRole("region", { name: "Основные показатели" }).getByRole("article")).toHaveCount(4);
  await expect(page.getByRole("link", { name: "Открыть кассу", exact: true })).toHaveAttribute("href", "/scanner");
  await expect(page.getByRole("link", { name: "Результаты рассылок", exact: true })).toHaveAttribute("href", "/campaigns");
  await expect(page.getByRole("heading", { name: "Посещения по дням", exact: true })).toBeHidden();
  const compactScreenshot = testInfo.outputPath("compact-overview.png");
  await page.screenshot({ path: compactScreenshot, fullPage: true });
  await testInfo.attach("compact-overview", { path: compactScreenshot, contentType: "image/png" });
  await page.getByText("Подробнее о бизнесе", { exact: true }).click();
  const kpi = page.locator("article.is-kpi").filter({ has: page.getByText("Посещения", { exact: true }) });
  for (const [label, days] of [["30 дней", 30], ["7 дней", 7], ["Сегодня", 1], ["Этот месяц", 30]] as const) {
    await page.getByRole("radio", { name: label, exact: true }).click();
    await expect(kpi.locator("strong")).toHaveText(String(days * 2));
    await expect(page.getByRole("img", { name: new RegExp(`Посещения по дням.*всего ${days * 2},`) })).toBeVisible();
  }
  await page.getByRole("combobox", { name: "Филиал" }).selectOption("b1");
  await expect(kpi.locator("strong")).toHaveText("30");
  await expect(page.getByRole("img", { name: /Посещения по дням.*всего 30,/ })).toBeVisible();

  state = "unavailable";
  await page.getByRole("radio", { name: "Сегодня", exact: true }).click();
  await expect(page.getByText("Данные графика недоступны")).toBeVisible();
  await expect(kpi.locator("strong")).toHaveText("1");
  await expect(page.getByText("За этот период посещений нет")).toHaveCount(0);
  await testInfo.attach("unavailable", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

  state = "zero";
  await page.getByRole("radio", { name: "7 дней", exact: true }).click();
  await expect(page.getByText("За этот период посещений нет")).toBeVisible();
  await expect(kpi.locator("strong")).toHaveText("0");
  await expect(page.getByText("Данные графика недоступны")).toHaveCount(0);
  await testInfo.attach("zero", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

  state = "error";
  await page.getByRole("radio", { name: "Сегодня", exact: true }).click();
  await expect(page.locator(".apple-overview").getByRole("alert")).toContainText("Не удалось обновить обзор");
  await expect(page.getByText("За этот период посещений нет")).toHaveCount(0);
  state = "ready";
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByRole("img", { name: /Посещения по дням.*всего 1,/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});
