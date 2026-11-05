import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

function qaURL(baseURL: string | undefined): string {
  if (!baseURL || (!process.env.CI && (!process.env.E2E_BASE_URL || new URL(baseURL).port === "8088"))) {
    throw new Error("Local tests require an explicit E2E_BASE_URL on a QA port other than 8088");
  }
  return baseURL;
}

for (const theme of ["light", "dark"]) {
test(`four-stage owner launch preserves appearance and shows a device QR in ${theme} theme`, async ({ page, baseURL }, testInfo) => {
  const qa = qaURL(baseURL);
  const qrURL = new URL("/join/guided-qa-device", qa).href;
  const mutations: string[] = [];
  let visitConfirmed = false;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((value) => localStorage.setItem("tappix:theme", value), theme);
  await page.context().addCookies([{ name: "tappix_csrf", value: "guided-qa", url: qa }]);
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    if (request.method() !== "GET") {
      mutations.push(`${request.method()} ${path}`);
      await route.fulfill({ status: 503, json: { success: false, error: { message: "Unexpected mutation" } } });
      return;
    }
    const data: Record<string, unknown> = {
      "/session/context": { identity: { companyId: "guided-qa", role: "company_owner" }, workspaces: [] },
      "/auth/me": { companyId: "guided-qa", role: "company_owner" },
      "/dashboard": { onboarding: { testCustomer: visitConfirmed } },
      "/system/compatibility": { contractVersion: 1 },
      "/branches": [{ id: "branch", name: "QA branch", address: "Main 1", active: true }],
      "/devices": [{ id: "device", branchId: "branch", name: "QA registration", kind: "qr", destination: "join", active: true, url: qrURL }],
      "/loyalty/rules": { welcomeBonus: 25, pointsPerVisit: 2, birthdayBonus: 75, visitsForReward: 8, rewardName: "Подарок" },
      "/settings/guest-portal": { loyaltyMode: "stamps", stampsTarget: 8, stampReward: "Подарок", primaryColor: "#123456", welcomeTitle: "Добро пожаловать", welcomeText: "Сохранённое описание", logoUrl: "/qa-logo.svg", backgroundUrl: "/qa-photo.svg" },
    };
    await route.fulfill({ status: path in data ? 200 : 503, json: path in data ? { success: true, data: data[path] } : { success: false, error: { message: `Unexpected QA request: ${path}` } } });
  });
  await page.route("**/qa-*.svg", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="100"><rect width="180" height="100" fill="#123456"/></svg>' }));
  await page.goto("/onboarding");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  const main = page.getByRole("main");
  await expect(page.getByRole("heading", { name: "Программа", exact: true })).toBeVisible();
  await expect(main.getByRole("listitem")).toHaveCount(4);
  await expect(main.getByRole("listitem").nth(0)).toContainText("Сохранено");
  await expect(main.getByRole("listitem").nth(1)).toContainText("Сохранено");
  await expect(main.getByRole("listitem").nth(2)).toContainText("Активен");
  await expect(main.getByRole("listitem").nth(3)).toContainText("Не подтверждён");
  await expect(page.getByLabel("Приветственный бонус", { exact: true })).toBeHidden();
  await page.getByText("Бонусы и экономика", { exact: true }).click();
  await expect(page.getByLabel("Приветственный бонус", { exact: true })).toHaveValue("25");

  const verifyLayout = async (stage: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await main.evaluate((root) => Array.from(root.querySelectorAll("button, input, textarea, select, h1, summary, .guided-shell > aside li")).filter((element) => element.clientWidth && element.scrollWidth > element.clientWidth + 2).map((element) => element.textContent))).toEqual([]);
    await testInfo.attach(stage, { body: await page.screenshot({ path: testInfo.outputPath(`${stage}.png`) }), contentType: "image/png" });
    const audit = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(audit.violations, `${stage}: WCAG A/AA including contrast`).toEqual([]);
  };
  await verifyLayout("program");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(page.getByRole("heading", { name: "Оформление", exact: true })).toBeVisible();
  await expect(page.getByLabel("Основной цвет", { exact: true })).toHaveValue("#123456");
  await expect(page.getByText("Пример прогресса награды, без оформления карты")).toBeVisible();
  await page.getByText("Логотип, фото и остальные настройки", { exact: true }).click();
  await expect(page.getByRole("img", { name: "Сохранённый логотип" })).toHaveJSProperty("naturalWidth", 180);
  await expect(page.getByRole("img", { name: "Сохранённое фото карты" })).toHaveJSProperty("naturalWidth", 180);
  await verifyLayout("appearance");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByRole("button", { name: "Сохранить и получить QR" }).click();
  await expect(page.getByRole("link", { name: "Открыть карту гостя" })).toHaveAttribute("href", qrURL);
  await expect(page.getByRole("img", { name: "QR регистрации клиента" })).toBeVisible();
  await verifyLayout("qr");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(page.getByRole("heading", { name: "Пробный визит", exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Пробный визит не подтверждён");
  await expect(page.getByRole("link", { name: "Открыть сканер сотрудника" })).toHaveAttribute("href", "/scanner");
  await verifyLayout("trial");
  visitConfirmed = true;
  await page.getByRole("button", { name: "Проверить посещение", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Подтверждённое посещение найдено");
  await page.reload();
  await expect(main.getByRole("listitem").nth(3)).toContainText("Есть посещение");
  expect(mutations).toEqual([]);
  expect(errors).toEqual([]);
});

test(`owner launch retries load and save failures without losing drafts in ${theme} theme`, async ({ page, baseURL }, testInfo) => {
  const qa = qaURL(baseURL);
  let failLoad = true;
  let failSave = true;
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  await page.context().addCookies([{ name: "tappix_csrf", value: "guided-qa", url: qa }]);
  await page.addInitScript((value) => localStorage.setItem("tappix:theme", value), theme);
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    if (request.method() !== "GET" && !(path === "/settings/guest-portal" && request.method() === "PATCH")) {
      writes.push({ path, body: request.postDataJSON() });
      await route.fulfill({ status: 503, json: { success: false, error: { message: "Unexpected mutation" } } });
      return;
    }
    if (path === "/settings/guest-portal" && ((request.method() === "GET" && failLoad) || (request.method() === "PATCH" && failSave))) {
      await route.fulfill({ status: 503, json: { success: false, error: { message: "Временно недоступно" } } });
      return;
    }
    if (request.method() !== "GET") writes.push({ path, body: request.postDataJSON() });
    const data: Record<string, unknown> = {
      "/session/context": { identity: { companyId: "guided-qa", role: "company_owner" }, workspaces: [] },
      "/auth/me": { companyId: "guided-qa", role: "company_owner" },
      "/dashboard": { onboarding: { testCustomer: false } },
      "/system/compatibility": { contractVersion: 1 },
      "/branches": [{ id: "branch", name: "QA branch", address: "Main 1", active: true }],
      "/devices": [{ id: "device", branchId: "branch", name: "QA registration", kind: "qr", destination: "join", active: true, url: new URL("/join/guided-qa-device", qa).href }],
      "/loyalty/rules": { welcomeBonus: 0, pointsPerVisit: 20, birthdayBonus: 0, visitsForReward: 8, rewardName: "Подарок" },
      "/settings/guest-portal": { loyaltyMode: "points", cashbackPercent: 7, primaryColor: "#123456", welcomeTitle: "Сохранено", welcomeText: "Описание", logoUrl: "/saved-logo.png", backgroundUrl: "/saved-photo.jpg" },
    };
    await route.fulfill({ status: path in data ? 200 : 503, json: path in data ? { success: true, data: data[path] } : { success: false, error: { message: `Unexpected QA request: ${path}` } } });
  });
  await page.goto("/onboarding");
  const main = page.getByRole("main");
  await expect(main.getByRole("alert")).toHaveText("Временно недоступно");
  await expect(page.getByRole("button", { name: "Продолжить" })).toHaveCount(0);
  failLoad = false;
  await page.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(page.getByRole("heading", { name: "Программа", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByLabel("Приветствие", { exact: true }).fill("Мой черновик");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByRole("button", { name: "Сохранить и получить QR" }).click();
  await expect(main.getByRole("alert")).toHaveText("Временно недоступно");
  await expect(page.getByRole("link", { name: "Открыть карту гостя" })).toHaveCount(0);
  await expect(page.getByText("Всё готово", { exact: true })).toHaveCount(0);
  await testInfo.attach("save-error", { body: await page.screenshot({ path: testInfo.outputPath("save-error.png") }), contentType: "image/png" });
  await page.getByRole("button", { name: "Назад" }).click();
  await expect(page.getByLabel("Приветствие", { exact: true })).toHaveValue("Мой черновик");
  await page.getByRole("button", { name: "Продолжить" }).click();
  failSave = false;
  await page.getByRole("button", { name: "Сохранить и получить QR" }).click();
  await expect(page.getByRole("img", { name: "QR регистрации клиента" })).toBeVisible();
  expect(writes).toEqual([{ path: "/settings/guest-portal", body: expect.objectContaining({ welcomeTitle: "Мой черновик", loyaltyMode: "points", cashbackPercent: 7, logoUrl: "/saved-logo.png", backgroundUrl: "/saved-photo.jpg" }) }]);
});
}
