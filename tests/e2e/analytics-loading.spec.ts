import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const metric = (value: number | null, previous: number | null = 0, scope = "company") => ({ value, previous, scope, state: value === null ? "no_data" : "ready" });
function summary(branch = false, empty = false) {
  const scope = branch ? "branch" : "company";
  const series = Array.from({ length: 30 }, (_, index) => {
    const firstVisits = empty ? 0 : index % 5 + 2;
    const repeatVisits = empty ? 0 : index % 7 + 4;
    return { date: `2026-09-${String(index + 1).padStart(2, "0")}`, firstVisits, repeatVisits, visits: firstVisits + repeatVisits };
  });
  return {
    period: { from: "2026-09-01T00:00:00+05:00", toExclusive: "2026-10-01T00:00:00+05:00", timezone: "Asia/Almaty" },
    previousPeriod: { from: "2026-08-02T00:00:00+05:00", toExclusive: "2026-09-01T00:00:00+05:00", timezone: "Asia/Almaty" },
    asOf: "2026-09-30T12:00:00+05:00", scope: { type: scope, branchId: branch ? "b1" : null },
    capabilities: { bonusRewards: true, bonusBalance: true, sales: false },
    metrics: {
      visits: metric(series.reduce((sum, row) => sum + row.visits, 0), 240, scope),
      activeGuests: metric(empty ? 0 : 124, 98, scope), returningGuests: metric(empty ? 0 : 78, 59, scope),
      returningShare: metric(empty ? null : 62.9, 60.2, scope), newRegistrations: metric(empty ? 0 : 46, 32),
      bonusCredited: metric(18500, 12000), bonusDebited: metric(4200, 0), rewardsRedeemed: metric(17, 12), bonusBalance: metric(96800, null),
    }, series,
  };
}
async function fixture(page: Page, theme = "light") {
  await page.context().addCookies([{ name: "tappix_csrf", value: "analytics-browser-fixture", url: test.info().project.use.baseURL as string || process.env.E2E_BASE_URL || "http://localhost:8088" }]);
  await page.addInitScript(value => localStorage.setItem("tappix:theme", value), theme);
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    let data: unknown;
    switch (url.pathname) {
      case "/api/v1/session/context": data = { identity: { role: "company_owner", firstName: "Армат", lastName: "" }, workspaces: [{ id: "fixture", name: "Tappix Studio", current: true, role: "company_owner", plan: "pro" }] }; break;
      case "/api/v1/auth/me": data = { role: "company_owner", firstName: "Армат", lastName: "" }; break;
      case "/api/v1/workspaces": data = [{ id: "fixture", name: "Tappix Studio", current: true, role: "company_owner", plan: "pro" }]; break;
      case "/api/v1/system/compatibility": data = { contractVersion: 1 }; break;
      case "/api/v1/branches": data = [{ id: "b1", name: "Центральный филиал" }, { id: "b2", name: "Филиал у парка" }]; break;
      case "/api/v1/analytics/summary": data = summary(url.searchParams.has("branchId")); break;
      case "/api/v1/analytics/audience": data = {
        ...summary(url.searchParams.has("branchId")),
        currentSegments: { scope: "company", inactiveSince: "2026-08-16T00:00:00+05:00", frequentGuests: metric(37, null), loyalGuests: metric(18, null), atRiskGuests: metric(12, null) },
        topGuests: [{ customerId: "c1", firstName: "Алия", lastName: "Садыкова", visits: 14 }, { customerId: "c2", firstName: "", lastName: "", visits: 11 }],
        peakHours: [{ weekday: 1, hour: 14, visits: 28 }, { weekday: 5, hour: 18, visits: 35 }],
      }; break;
      default: await route.fulfill({ status: 503, json: { success: false, error: { message: "Optional report must not load" } } }); return;
    }
    await route.fulfill({ json: { success: true, data } });
  });
}
async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  const clipped = await page.getByTestId("analytics-workspace").evaluate(root => Array.from(root.querySelectorAll("button, select, article, h2, td, th")).filter(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 2).map(element => element.textContent));
  expect(clipped).toEqual([]);
  const wideTables = await page.getByTestId("analytics-workspace").evaluate(root => Array.from(root.querySelectorAll("table")).filter(table => table.clientWidth > (table.parentElement?.clientWidth || 0) + 2).map(table => table.caption?.textContent));
  expect(wideTables).toEqual([]);
}

for (const theme of ["light", "dark"]) {
  test(`analytics layout, chart and keyboard navigation in ${theme} theme`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await fixture(page, theme);
    const requests: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/v1/")) requests.push(request.url()); });
    await page.goto("/analytics");
    const visits = page.getByRole("article", { name: "Посещения", exact: true });
    await expect(visits).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(4);
    await expect(page.getByRole("img", { name: /Посещения по дням/ })).toBeVisible();
    await expectNoOverflow(page);
    expect(requests.filter(url => url.includes("/analytics/"))).toHaveLength(1);
    // Development StrictMode repeats shell mount requests; production does not.
    expect(new Set(requests).size).toBeLessThanOrEqual(7);
    await testInfo.attach("initial-api-requests", { body: JSON.stringify(requests, null, 2), contentType: "application/json" });
    const result = await new AxeBuilder({ page }).include('[data-testid="analytics-workspace"]').analyze();
    expect(result.violations).toEqual([]);
    await testInfo.attach(`analytics-${theme}`, { body: await page.screenshot({ path: testInfo.outputPath(`analytics-${theme}.png`), fullPage: true }), contentType: "image/png" });

    await page.getByRole("tab", { name: "Сводка", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Клиенты", exact: true })).toBeFocused();
    await expect(page.getByRole("article", { name: "Частые гости", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Алия Садыкова", exact: true })).toBeVisible();
    await expectNoOverflow(page);
    await testInfo.attach(`analytics-customers-${theme}`, { body: await page.screenshot({ path: testInfo.outputPath(`analytics-customers-${theme}.png`), fullPage: true }), contentType: "image/png" });
    await page.keyboard.press("End");
    await expect(page.getByRole("tab", { name: "Бонусы и награды", exact: true })).toBeFocused();
    await expect(page.getByRole("article", { name: "Баланс бонусов" })).toContainText("Сейчас");
    await expectNoOverflow(page);
    await page.keyboard.press("Home");
    await page.getByRole("button", { name: "Определение: Новые регистрации", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/Созданные записи клиентов за период/)).toBeVisible();
    await expectNoOverflow(page);
    await page.keyboard.press("Escape");
    await expect(page.getByText(/Созданные записи клиентов за период/)).not.toBeVisible();

    await page.getByRole("button", { name: "Таблица посещений", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("table", { name: "Посещения по дням" })).toBeVisible();
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
    const before = requests.length;
    await page.getByLabel("Период аналитики").selectOption("week");
    await expect(page).toHaveURL(/period=week/);
    await expect(visits).toBeVisible();
    expect(requests.length - before).toBeLessThanOrEqual(2);
    await page.getByLabel("Филиал аналитики").selectOption("b1");
    await expect(page).toHaveURL(/branchId=b1/);
    await expect(visits).toContainText("Выбранный филиал");
    await expect(page.getByRole("article", { name: "Новые регистрации" })).toContainText("Вся компания");
    await page.reload();
    await expect(page.getByLabel("Период аналитики")).toHaveValue("week");
    await expect(page.getByLabel("Филиал аналитики")).toHaveValue("b1");
  });
}

test("analytics loading, errors, retry and no-data states remain distinct", async ({ page }) => {
  await fixture(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let fail = true;
  await page.route("**/api/v1/analytics/summary?**", async route => {
    if (fail) { await held; await route.fulfill({ status: 403, json: { success: false, error: { message: "Нет доступа к аналитике" } } }); }
    else await route.fulfill({ json: { success: true, data: summary(false, true) } });
  });
  try {
    await page.goto("/analytics");
    await expect(page.getByTestId("analytics-workspace").getByRole("status")).toContainText("Загружаем аналитику");
    expect(await page.getByRole("article").count()).toBe(0);
    release();
    await expect(page.getByTestId("analytics-workspace").getByRole("alert")).toContainText("Нет доступа к аналитике");
    expect(await page.getByRole("article").count()).toBe(0);
    fail = false;
    await page.getByRole("button", { name: "Повторить загрузку аналитики" }).click();
    await expect(page.getByText("За этот период посещений нет")).toBeVisible();
    await expect(page.getByText("Доля не рассчитана")).toBeVisible();
    await expectNoOverflow(page);
  } finally { release(); }
});

test("analytics custom dates are applied together and survive navigation", async ({ page }) => {
  await fixture(page);
  await page.goto("/analytics");
  await expect(page.getByRole("article", { name: "Посещения", exact: true })).toBeVisible();
  const requests: string[] = [];
  page.on("request", request => { if (request.url().includes("/analytics/summary")) requests.push(request.url()); });
  await page.getByLabel("Период аналитики").selectOption("custom");
  await page.getByLabel("Начало периода").fill("2026-09-03");
  expect(requests).toHaveLength(0);
  await page.getByLabel("Конец периода").fill("2026-09-20");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page).toHaveURL(/period=custom.*from=2026-09-03.*to=2026-09-20/);
  await expect(page.getByRole("article", { name: "Посещения", exact: true })).toBeVisible();
  await expectNoOverflow(page);
  await page.getByLabel("Период аналитики").selectOption("week");
  await page.goBack();
  await expect(page.getByLabel("Период аналитики")).toHaveValue("custom");
  await expect(page.getByLabel("Начало периода")).toHaveValue("2026-09-03");
});

test("analytics remains usable at 200 percent zoom", async ({ page }, testInfo) => {
  // 1440px at 200% browser zoom has a 720 CSS-pixel layout viewport.
  // CSS zoom alone leaves media queries at 1440 and is not browser zoom.
  await page.setViewportSize({ width: 720, height: 500 });
  for (const theme of ["light", "dark"]) {
    await fixture(page, theme);
    await page.goto("/analytics");
    await expect(page.getByRole("article", { name: "Посещения", exact: true })).toBeVisible();
    await expectNoOverflow(page);
    await page.getByRole("button", { name: "Таблица посещений", exact: true }).click();
    await expect(page.getByRole("table", { name: "Посещения по дням" })).toBeVisible();
    await expectNoOverflow(page);
    await testInfo.attach(`analytics-200-percent-${theme}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
});

for (const theme of ["light", "dark"]) {
  test(`sales gating, scoped values and historical disclosure in ${theme} theme`, async ({ page }, testInfo) => {
    await fixture(page, theme);
    const requests: string[] = [];
    page.on("request", request => { if (request.url().includes("/analytics/")) requests.push(request.url()); });
    await page.route("**/api/v1/analytics/summary?**", route => route.fulfill({ json: { success: true, data: { ...summary(true), capabilities: { bonusRewards: true, bonusBalance: true, sales: true } } } }));
    await page.route("**/api/v1/analytics/sales-summary?**", route => route.fulfill({ json: { success: true, data: { ...summary(true), currency: "KZT", unavailableReason: null, metrics: { revenue: metric(24000, 0, "branch"), transactions: metric(8, 0, "branch"), averageCheck: metric(3000, null, "branch") } } } }));
    await page.route("**/api/v1/analytics/business", route => route.fulfill({ json: { success: true, data: {
      currency: "KZT", averageCheck: { overall: 3000, participants: 3200 },
      ltv: { totalRevenue: 148000, average: 9400, median: 8700, customers: 18 },
      repeatPurchase: { windows: [{ days: 30, repeatPurchaseRate: 40 }, { days: 60, repeatPurchaseRate: 55 }], averageDaysToSecondPurchase: 12 },
      branches: [{ id: "b1", name: "Центральный филиал", transactions: 32, revenue: 96000, averageCheck: 3000 }],
    } } }));
    await page.goto("/analytics?period=week&branchId=b1");
    await expect(page.getByRole("article", { name: "Посещения", exact: true })).toBeVisible();
    expect(requests.some(url => url.includes("/sales-summary") || url.endsWith("/business"))).toBe(false);
    const sales = page.getByRole("tab", { name: "Продажи", exact: true });
    if (!await sales.count()) {
      testInfo.annotations.push({ type: "POS flag", description: "This build has POS disabled; verified Sales remains hidden despite server capability. Run with NEXT_PUBLIC_POS_INTEGRATIONS_ENABLED=true for Sales interaction coverage." });
      return;
    }
    await sales.click();
    await expect(page.getByRole("article", { name: "Выручка", exact: true })).toContainText("Выбранный филиал");
    expect(requests.some(url => url.includes("/sales-summary?period=week&branchId=b1"))).toBe(true);
    expect(requests.some(url => url.endsWith("/business"))).toBe(false);
    await page.getByText("История продаж и повторные покупки · вся компания", { exact: true }).click();
    await expect(page.getByText("Исторический LTV", { exact: true })).toBeVisible();
    await expect(page.getByText(/Вся компания · за всё время/)).toBeVisible();
    await expectNoOverflow(page);
    const accessibility = await new AxeBuilder({ page }).include('[data-testid="analytics-workspace"]').analyze();
    expect(accessibility.violations).toEqual([]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await testInfo.attach(`analytics-sales-${theme}`, { body: await page.screenshot({ path: testInfo.outputPath(`analytics-sales-${theme}.png`), fullPage: true }), contentType: "image/png" });
  });
}
