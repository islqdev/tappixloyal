import { expect, test } from "@playwright/test";

test("login navigation stays aligned and usable without covering any form state", async ({ page }, testInfo) => {
  await page.goto("/login");
  const nav = page.getByRole("navigation", { name: "Навигация" });
  const brand = nav.getByRole("link", { name: "Tappix — на главную" });
  const connect = nav.getByRole("link", { name: "Подключить Tappix" });
  await expect(brand).toBeVisible();
  await expect(connect).toHaveAttribute("href", "/welcome/pricing");
  await expect(brand).toHaveAttribute("href", "/welcome");
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
  for (const link of [brand, connect]) {
    const box = await link.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  async function checkLayout() {
    const navigation = await nav.boundingBox();
    const section = await page.locator(".business-login > section").boundingBox();
    expect(navigation).not.toBeNull();
    expect(section).not.toBeNull();
    expect(navigation!.y + navigation!.height).toBeLessThanOrEqual(section!.y);
    expect(Math.abs(navigation!.x - section!.x)).toBeLessThan(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await checkLayout();
  await page.screenshot({ path: testInfo.outputPath("login.png"), fullPage: true });
  await brand.focus();
  await expect(brand).toBeFocused();
  await page.getByRole("button", { name: "Забыли пароль?" }).click();
  await expect(page.getByRole("heading", { name: "Восстановление пароля" })).toBeVisible();
  await checkLayout();
  await page.getByRole("button", { name: "Вернуться ко входу" }).click();
  await expect(page.getByRole("heading", { name: "Вход в Tappix" })).toBeVisible();
  await page.goto("/login?reset=layout-test-only");
  await expect(page.getByRole("heading", { name: "Новый пароль", exact: true })).toBeVisible();
  await checkLayout();
  if (testInfo.project.name === "desktop") {
    for (const width of [768, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await checkLayout();
      await page.screenshot({ path: testInfo.outputPath(`login-reset-${width}.png`), fullPage: true });
    }
  }
});
