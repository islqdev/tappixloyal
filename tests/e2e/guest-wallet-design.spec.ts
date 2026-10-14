import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("live guest card: themes, solid brand colors, recent activity and QR", async ({ page, baseURL }, testInfo) => {
  expect(process.env.E2E_BASE_URL).toBeTruthy();
  if (!process.env.CI) expect(new URL(baseURL!).port).not.toBe("8088");
  let primaryColor = "#6352ee";
  let lastVisit: string | null = "2026-09-29T08:00:00Z";
  const writes: string[] = [];
  await page.route("**/api/v1/**", async route => {
    if (route.request().method() !== "GET") writes.push(route.request().url());
    const path = new URL(route.request().url()).pathname.split("/").pop()!;
    const data: Record<string, unknown> = {
      me: { id: "demo-guest", firstName: "Мадина", company: "Кофейня Лист", companySlug: "list", points: 40, lastVisit, portal: { primaryColor } },
      wallet: {
        customerCode: "123456", bonusValue: 40,
        loyalty: { mode: "stamps", progress: 4, target: 6, remaining: 2, eligible: false, rewardTitle: "Кофе в подарок" },
        level: { current: "Гость", next: "", remaining: 0, progress: 0, nextMin: 0 },
        nextReward: { title: "", target: 0, remaining: 0 },
      },
      history: [{ operation: "credit", amount: 10, balanceAfter: 40, description: "Бонусы за покупку", createdAt: "2026-09-30T08:00:00Z" }],
      rewards: [], telegram: { configured: true, linked: false, subscribed: false },
      email: { email: "", delivery: "test" },
    };
    expect(Object.hasOwn(data, path)).toBeTruthy();
    await route.fulfill({ json: { success: true, data: data[path] } });
  });
  await page.goto("/customer");
  const wallet = page.locator(".customer-app");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Кофе в подарок");
  await expect(page.getByRole("img", { name: "4 из 6 посещений" })).toBeVisible();
  const recent = page.getByRole("region", { name: "Последний визит" });
  await expect(recent).toContainText("Визит отмечен");
  await expect(recent).toContainText("29 сентября");
  await expect(recent).toContainText("+1");
  await expect(recent).not.toContainText("+10");
  await expect(recent).not.toContainText("Сегодня");

  for (const color of ["#6352ee", "#fff1c7"]) {
    primaryColor = color;
    await page.reload();
    for (const theme of ["light", "dark"] as const) {
      await expect(wallet).toBeVisible();
      if (await wallet.getAttribute("data-wallet-theme") !== theme) {
        await page.getByRole("button", { name: theme === "dark" ? "Включить тёмную тему" : "Включить светлую тему" }).click();
      }
      await expect(wallet).toHaveAttribute("data-wallet-theme", theme);
      await wallet.evaluate(async element => {
        await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
      });
      await expect(page.getByRole("button", { name: "Показать QR", exact: true })).toBeInViewport();
      expect(await new AxeBuilder({ page }).include(".customer-app").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze().then(result => result.violations)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`wallet-${color.slice(1)}-${theme}.png`) });
      if (testInfo.project.name === "mobile-430" && color === "#6352ee" && theme === "light") {
        const viewport = page.viewportSize()!;
        await page.setViewportSize({ width: 430, height: 900 });
        await page.screenshot({ path: testInfo.outputPath("wallet-product.png"), scale: "css" });
        await page.setViewportSize(viewport);
      }
      await page.getByRole("button", { name: "Настройки карты" }).click();
      await expect(page.getByRole("region", { name: "Доступ по email" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Добавить карту в Telegram" })).toBeEnabled();
      await wallet.evaluate(async element => {
        await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
      });
      expect(await new AxeBuilder({ page }).include(".customer-app").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze().then(result => result.violations)).toEqual([]);
      await page.getByRole("button", { name: "Карта гостя", exact: true }).click();
    }
  }
  await page.reload();
  await expect(wallet).toHaveAttribute("data-wallet-theme", "dark");
  await page.getByRole("button", { name: "Показать QR", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("123 456");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Вся история" }).click();
  await expect(page.getByText("Бонусы за покупку")).toBeVisible();
  await page.getByRole("button", { name: "Карта гостя", exact: true }).click();
  const avatar = page.getByRole("button", { name: "Выбрать аватар" });
  await avatar.click();
  const picker = page.getByRole("dialog", { name: "Выберите аватар" });
  await expect(picker.getByRole("button", { name: /Мужской аватар/ })).toHaveCount(4);
  await expect(picker.getByRole("button", { name: /Женский аватар/ })).toHaveCount(4);
  await expect(picker.locator('input[type="file"]')).toHaveCount(0);
  expect(await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze().then(result => result.violations)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("avatar-picker.png"), scale: "css" });
  await picker.getByRole("button", { name: "Женский аватар 2", exact: true }).click();
  await expect(avatar).toBeFocused();
  await page.reload();
  await expect(avatar.getByRole("img", { name: "Женский аватар 2" })).toBeVisible();
  await avatar.click();
  await expect(picker.getByRole("button", { name: "Женский аватар 2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(avatar).toBeFocused();
  lastVisit = null;
  await page.reload();
  await expect(recent).toContainText("Ваш первый визит ещё впереди");
  await expect(recent).not.toContainText("Визит отмечен");
  expect(writes).toEqual([]);
});
