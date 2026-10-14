import { expect, test, type Page, type Route } from "@playwright/test";

test.beforeEach(async ({ baseURL }) => {
  expect(process.env.E2E_BASE_URL, "Use an explicit QA URL for guest recovery").toBeTruthy();
  if (!process.env.CI) expect(new URL(baseURL!).port).not.toBe("8088");
});

const profile = { firstName: "Анна", company: "Тестовое заведение", companySlug: "recovery", points: 0, portal: {} };
const wallet = {
  customerCode: "123456",
  loyalty: { mode: "stamps", target: 5, progress: 0, remaining: 5, rewardTitle: "Подарок" },
  level: { current: "Старт", next: "Серебро", remaining: 100, progress: 0, nextMin: 100 },
  nextReward: { title: "Подарок", remaining: 5 },
};

async function mockAPI(page: Page, handle: (route: Route, path: string) => Promise<void>) {
  // Every API request is intercepted; no fallback to a live delivery provider.
  await page.route("**/api/v1/**", route => handle(route, new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")));
}

const success = (route: Route, data: unknown) => route.fulfill({ json: { success: true, data } });
const unavailable = (route: Route, code = "EMAIL_UNAVAILABLE") => route.fulfill({ status: 503, json: { success: false, error: { code, message: "private provider detail" } } });

test("channel checks recover without sending, unlinking, or blocking the browser QR", async ({ page }, testInfo) => {
  let recovered = false;
  const mutations: string[] = [];
  const unexpected: string[] = [];
  await mockAPI(page, async (route, path) => {
    const method = route.request().method();
    if (method !== "GET") {
      mutations.push(`${method} ${path}`);
      await route.abort("blockedbyclient");
    } else if (path === "/customer/telegram") {
      await success(route, { configured: recovered, linked: false, subscribed: false });
    } else if (path === "/customer/email") {
      if (recovered) await success(route, { email: "", delivery: "test" });
      else await unavailable(route);
    } else if (path === "/customer/me") await success(route, profile);
    else if (path === "/customer/wallet") await success(route, wallet);
    else if (["/customer/history", "/customer/rewards"].includes(path)) await success(route, []);
    else { unexpected.push(path); await route.abort("blockedbyclient"); }
  });
  await page.goto("/customer");
  await page.getByRole("button", { name: "Настройки карты" }).click();
  await expect(page.getByText(/Не удалось проверить подключение email/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Добавить карту в Telegram" })).toBeDisabled();
  await page.getByLabel("Email", { exact: true }).fill("guest@example.com");
  await page.getByRole("button", { name: "Показать QR" }).click();
  await expect(page.getByRole("dialog")).toContainText("123 456");
  await page.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath("channels-unavailable.png"), fullPage: true });
  recovered = true;
  await page.getByRole("button", { name: "Повторить проверку email" }).click();
  await expect(page.getByText(/Тестовая почта Mailpit/)).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("guest@example.com");
  await page.getByRole("button", { name: "Проверить доступность Telegram" }).click();
  await expect(page.getByRole("button", { name: "Добавить карту в Telegram" })).toBeEnabled();
  expect(mutations).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("Telegram link failures remain retryable and never force a disconnect", async ({ page }) => {
  const mutations: string[] = [];
  await mockAPI(page, async (route, path) => {
    if (route.request().method() !== "GET") {
      mutations.push(`${route.request().method()} ${path}`);
      await unavailable(route, "TELEGRAM_UNAVAILABLE");
    } else if (path === "/customer/me") await success(route, profile);
    else if (path === "/customer/wallet") await success(route, wallet);
    else if (path === "/customer/email") await success(route, { email: "", delivery: "external" });
    else if (path === "/customer/telegram") await success(route, { configured: true, linked: false, subscribed: false });
    else if (["/customer/history", "/customer/rewards"].includes(path)) await success(route, []);
    else await route.abort("blockedbyclient");
  });
  await page.goto("/customer");
  await page.getByRole("button", { name: "Настройки карты" }).click();
  const connect = page.getByRole("button", { name: "Добавить карту в Telegram" });
  await connect.click();
  await expect(page.getByRole("region", { name: "Telegram", exact: true }).getByRole("alert")).toContainText("Повторите попытку");
  await expect(page.getByText("private provider detail")).toHaveCount(0);
  await connect.click();
  await expect(connect).toBeEnabled();
  await page.getByRole("button", { name: "Показать QR" }).click();
  await expect(page.getByRole("dialog")).toContainText("123 456");
  expect(mutations).toEqual(["POST /customer/telegram/link", "POST /customer/telegram/link"]);
});

test("failed Telegram login can switch to email; Mailpit never claims external delivery", async ({ page }, testInfo) => {
  const mutations: string[] = [];
  await mockAPI(page, async (route, path) => {
    if (route.request().method() === "POST" && !path.includes("/auth/refresh")) mutations.push(path);
    if (path === "/customer/otp/request") await unavailable(route, "TELEGRAM_UNAVAILABLE");
    else if (path === "/customer/email/login/request") await success(route, { delivery: "test", expiresIn: 300 });
    else if (path === "/customer/email/login/verify") await route.fulfill({ status: 401, json: { success: false, error: { code: "CODE_INVALID", message: "private account detail" } } });
    else await route.fulfill({ status: 401, json: { success: false } });
  });
  await page.goto("/customer?company=recovery");
  await page.getByLabel("Телефон, указанный в карте").fill("+77000000000");
  await page.getByRole("button", { name: "Получить код в Telegram" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Повторите попытку");
  await expect(page.getByLabel("Телефон, указанный в карте")).toHaveValue("+77000000000");
  await page.getByRole("button", { name: "Войти по подтверждённому email" }).click();
  await page.getByLabel("Email", { exact: true }).fill("guest@example.com");
  await page.getByRole("button", { name: "Получить код на email" }).click();
  await expect(page.getByText(/Тестовая почта Mailpit/)).toBeVisible();
  await expect(page.getByText(/код будет отправлен|Введите код подтверждения из письма/)).toHaveCount(0);
  await page.getByLabel("Код из письма").fill("123456");
  await page.getByRole("button", { name: "Открыть карту", exact: true }).click();
  await expect(page.getByText(/Неверный или истёкший код/)).toBeVisible();
  await expect(page.getByLabel("Код из письма")).toHaveValue("123456");
  await expect(page.getByText(/private account detail|private provider detail/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Показать QR" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Войти через Telegram" })).toBeEnabled();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath("email-test-delivery-recovery.png"), fullPage: true });
  await page.getByRole("button", { name: "Изменить адрес или запросить код снова" }).click();
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("guest@example.com");
  await expect(page.getByLabel("Код из письма")).toHaveCount(0);
  expect(mutations).toEqual(["/customer/otp/request", "/customer/email/login/request", "/customer/email/login/verify"]);
});
