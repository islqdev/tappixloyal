import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("compact FAQ, interactive product scene and restored documents", async ({ page, baseURL }, testInfo) => {
  expect(process.env.E2E_BASE_URL).toBeTruthy();
  if (!process.env.CI) expect(new URL(baseURL!).port).not.toBe("8088");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const apiRequests: string[] = [];
  await page.route("**/api/v1/**", route => {
    apiRequests.push(route.request().url());
    return route.fulfill({ status: 503, json: { success: false } });
  });
  await page.goto("/welcome");
  await expect(page.locator("#faq details")).toHaveCount(3);
  await expect(page.getByText("Пример карты. Данные вымышленные.")).toHaveCount(0);
  await expect(page.getByText("Перед первым запуском")).toHaveCount(0);
  const scene = page.getByTestId("product-scene");
  const progress = scene.locator('span[role="status"]');
  for (const theme of ["light", "dark"] as const) {
    if (theme === "dark") await page.getByRole("button", { name: "Включить тёмную тему" }).click();
    await scene.getByRole("button", { name: "Добавить пробный визит" }).click();
    await expect(progress).toHaveText("Ещё 1 посещение");
    await scene.getByRole("button", { name: "Добавить пробный визит" }).click();
    await expect(progress).toHaveText("Награда доступна в примере");
    await scene.screenshot({ path: testInfo.outputPath(`scene-${theme}.png`) });
    await page.getByRole("button", { name: "Қаз", exact: true }).click();
    await expect(progress).toHaveText("Үлгіде сыйлық қолжетімді");
    expect(await page.getByTestId("hero-phone").evaluate(el => {
      const screen = el.firstElementChild!;
      return screen.scrollHeight - screen.clientHeight;
    })).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "Рус", exact: true }).click();
    await scene.getByRole("button", { name: "Повторить пример карты" }).click();
    await page.locator("#faq").screenshot({ path: testInfo.outputPath(`faq-${theme}.png`) });
    await page.locator("footer").screenshot({ path: testInfo.outputPath(`footer-${theme}.png`) });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath(`hero-${theme}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include("#faq").include("footer").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations).toEqual([]);
  }
  await page.getByRole("link", { name: "Все вопросы и ответы" }).click();
  await expect(page).toHaveURL(/\/welcome\/help#faq$/);
  await expect(page.locator("#faq details")).toHaveCount(10);
  for (const slug of ["privacy", "terms", "consent", "cookies"]) {
    const response = await page.goto(`/legal/${slug}`);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("Предварительная версия", { exact: true })).toBeVisible();
    await expect(page.locator("[data-marketing-theme]")).toHaveAttribute("data-marketing-theme", "dark");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.screenshot({ path: testInfo.outputPath("document.png") });
  const invalid = await page.goto("/legal/not-a-document");
  expect(invalid?.status()).toBe(404);
  expect(apiRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test("reduced motion keeps product controls working without animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/welcome");
  const scene = page.getByTestId("product-scene");
  await scene.getByRole("button", { name: "Добавить пробный визит" }).click();
  expect(await scene.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(scene.getByRole("status")).toHaveText("Ещё 1 посещение");
});
