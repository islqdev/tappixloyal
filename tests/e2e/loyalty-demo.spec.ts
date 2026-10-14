import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("public loyalty demo completes locally and resets on reload", async ({ page }, testInfo) => {
  const apiRequests: string[] = [];
  const errors: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "__demoStorageWrites", { value: [], configurable: true });
    Storage.prototype.setItem = function (key: string) {
      (window as unknown as { __demoStorageWrites: string[] }).__demoStorageWrites.push(key);
    };
  });

  await page.goto("/demo");
  await expect(page).toHaveURL(/\/demo$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Программа лояльности Tappix");
  await expect(page.getByRole("status")).toContainText("4 из 6");
  await expect(page.getByRole("link", { name: /На главную/ })).toHaveAttribute("href", "/welcome");
  const qrToggle = page.getByRole("button", { name: "Показать QR" });
  await qrToggle.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("img", { name: "Демонстрационный QR-код" })).toBeVisible();
  await expect(page.getByText("TAPPIX DEMO ONLY - NOT A CUSTOMER CARD")).toBeVisible();

  const add = page.getByRole("button", { name: "Засчитать демо-визит" });
  const redeem = page.getByRole("button", { name: "Выдать награду" });
  await expect(redeem).toBeDisabled();
  await add.click();
  await expect(page.getByRole("status")).toContainText("5 из 6");
  await expect(page.getByLabel("Прогресс на кассе")).toContainText("5 из 6");
  await add.click();
  await expect(page.getByRole("status")).toContainText("6 из 6. Награда доступна");
  await expect(add).toBeDisabled();
  await redeem.click();
  await expect(page.getByRole("status")).toContainText("Награда выдана");
  await expect(redeem).toBeDisabled();
  await page.getByRole("button", { name: "Начать заново" }).click();
  await expect(page.getByRole("status")).toContainText("4 из 6");
  await expect(page.getByRole("button", { name: "Показать QR" })).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => (window as unknown as { __demoStorageWrites: string[] }).__demoStorageWrites)).toEqual([]);
  await add.click();
  await page.reload();
  await expect(page.getByRole("status")).toContainText("4 из 6");

  for (const image of await page.locator("img").all()) {
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations).toEqual([]);
  expect(apiRequests).toEqual([]);
  expect(errors).toEqual([]);
  const screenshot = testInfo.outputPath("loyalty-demo.png");
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach("loyalty-demo", { path: screenshot, contentType: "image/png" });
});
