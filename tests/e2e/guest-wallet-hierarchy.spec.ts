import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function expectAccessibleWallet(page: Page) {
  const semantics = await new AxeBuilder({ page }).include(".customer-app")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"]).disableRules(["color-contrast"]).analyze();
  // Tenant photos vary. Enforce contrast on every neutral surface and the solid QR button.
  const contrast = await new AxeBuilder({ page })
    .include(".customer-header")
    .include(".customer-screen > :not(.customer-hero)")
    .include(".customer-cashier-button").include(".customer-tabbar")
    .withRules(["color-contrast"]).analyze();
  expect([...semantics.violations, ...contrast.violations]).toEqual([]);
}

test.beforeEach(async ({ baseURL }) => {
  expect(process.env.E2E_BASE_URL, "Use an explicit QA URL for the wallet suite").toBeTruthy();
  if (!process.env.CI) {
    expect(new URL(baseURL!).port, "Production 8088 is not a local wallet QA target").not.toBe("8088");
  }
});

for (const theme of ["light", "dark"] as const) {
for (const mode of ["points", "stamps", "tier", "discount"]) {
  test(`guest wallet hierarchy: ${theme}, ${mode}, zero, available and no reward`, async ({ page }, testInfo) => {
    let state: "zero" | "available" | "complete" | "no-reward" = "zero";
    const errors: string[] = [];
    const unexpectedRequests: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(saved => {
      localStorage.setItem("tappix:guest-theme", saved);
    }, theme);
    await page.route("**/api/v1/**", async route => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "");
      const fixtures: Record<string, unknown> = {
        "/customer/me": {
          firstName: "Анна", company: "Dentline", companySlug: "dentline", points: 20,
          logoUrl: "/tappix-mark.png",
          portal: { primaryColor: "#24865b", backgroundUrl: "/marketing/qr-reception.jpg", themeMode: theme },
        },
        "/customer/wallet": {
          customerCode: "123456", bonusValue: 0,
          loyalty: {
            mode, target: mode === "stamps" && state !== "no-reward" ? 5 : 0,
            progress: mode === "stamps" && state === "complete" ? 5 : 0,
            remaining: mode === "stamps" && state !== "complete" && state !== "no-reward" ? 5 : 0,
            eligible: mode === "stamps" && state === "complete", rewardTitle: state === "no-reward" ? "" : "Подарок за визиты", discountPercent: 0,
          },
          level: { current: "Bronze", next: "Silver", remaining: 500, progress: 0, nextMin: 500 },
          nextReward: { title: "Необоснованный подарок", remaining: 0, target: 25 },
          referralUrl: "https://example.com/join",
        },
        "/customer/rewards": state === "available" ? [
          { id: "later", name: "Поздний подарок", status: "available", expiresAt: "2099-12-20T00:00:00Z" },
          { id: "soon", name: "Персональный подарок за регулярные посещения", status: "available", expiresAt: "2099-12-10T00:00:00Z" },
        ] : [],
        "/customer/history": [{ operation: "credit", amount: 20, balanceAfter: 20, description: "Бонусы за посещение", createdAt: "2026-09-30T08:00:00Z" }],
        "/customer/telegram": { configured: true, linked: false, subscribed: false },
        "/customer/email": { email: "", delivery: "test" },
      };
      if (route.request().method() !== "GET" || !Object.hasOwn(fixtures, path)) {
        unexpectedRequests.push(`${route.request().method()} ${path}`);
        await route.abort("blockedbyclient");
        return;
      }
      await route.fulfill({ json: { success: true, data: fixtures[path] } });
    });

    for (const nextState of ["zero", "available", "complete", "no-reward"] as const) {
      state = nextState;
      await page.goto("/customer");
      await expect(page.locator(".customer-app")).toHaveAttribute("data-wallet-theme", theme);
      const summary = page.getByRole("region", { name: "Ближайшая награда" });
      const qr = page.getByRole("button", { name: /Показать QR/ });
      await expect(summary).toBeVisible();
      await expect(summary).toContainText(state === "available"
        ? "Персональный подарок за регулярные посещения"
        : mode === "stamps" && state !== "no-reward" ? state === "zero" ? "Подарок за визиты после 5-го визита" : "Награда доступна" : "Наград пока нет");
      await expect(page.getByText("Необоснованный подарок")).toHaveCount(0);
      if (state === "available") await expect(summary).toContainText("Награда доступна");
      else if (state !== "complete") await expect(page.getByText("Награда доступна", { exact: true })).toHaveCount(0);
      await expect(qr).toBeInViewport();
      const headingBox = (await page.locator(".customer-hero h1").boundingBox())!;
      const rewardBox = (await summary.boundingBox())!;
      const qrBox = (await qr.boundingBox())!;
      const navBox = (await page.getByRole("navigation", { name: "Навигация по карте" }).boundingBox())!;
      expect(headingBox.y + headingBox.height).toBeLessThanOrEqual(rewardBox.y);
      expect(rewardBox.y + rewardBox.height).toBeLessThanOrEqual(qrBox.y);
      expect(qrBox.y + qrBox.height).toBeLessThanOrEqual(navBox.y + navBox.height);
      expect(Math.abs(qrBox.width - qrBox.height)).toBeLessThan(1);
      expect(Math.abs(qrBox.x + qrBox.width / 2 - (navBox.x + navBox.width / 2))).toBeLessThan(1);
      await expect(qr).toHaveCSS("border-radius", "50%");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await expect.poll(() => page.locator(".customer-logo img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
      await expect(page.locator(".customer-hero")).toHaveCSS("background-image", /qr-reception\.jpg/);
      await expectAccessibleWallet(page);
      const screenshot = testInfo.outputPath(`${mode}-${state}.png`);
      await page.screenshot({ path: screenshot, fullPage: true });
      await testInfo.attach(`${mode}-${state}`, { path: screenshot, contentType: "image/png" });

      await qr.click();
      await expect(page.getByRole("dialog")).toContainText("123 456");
      await expect(page.locator(".cashier-qr svg")).toBeVisible();
      await expect(page.getByRole("img", { name: "QR карты для сотрудника" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(qr).toBeFocused();
      await page.getByRole("button", { name: "Настройки карты" }).click();
      await expect(page.getByRole("button", { name: "Добавить карту в Telegram" })).toBeVisible();
      await expect(page.getByRole("region", { name: "Доступ по email" })).toBeVisible();
      await page.getByRole("button", { name: "На главный экран", exact: true }).click();
      await expect(page.getByText(/На iPhone: откройте карту в Safari/)).toBeVisible();
      await page.getByRole("button", { name: "История", exact: true }).click();
      await expect(page.getByText("Бонусы за посещение")).toBeVisible();
      await page.getByRole("button", { name: "Карта гостя", exact: true }).click();
      await page.getByRole("button", { name: "Награды", exact: true }).click();
      await expect(page.getByText("Необоснованный подарок")).toHaveCount(0);
      if (state === "available") await expect(page.getByText("Персональный подарок за регулярные посещения")).toBeVisible();
      else if (mode !== "stamps" || state === "no-reward") await expect(page.getByText("Подарков пока нет")).toBeVisible();
      else if (state === "complete") await expect(page.getByText("Награда доступна. Покажите карту сотруднику")).toBeVisible();
    }
    expect(errors).toEqual([]);
    expect(unexpectedRequests).toEqual([]);
  });
}
}
