import { expect, test } from "@playwright/test";

const profile = {
  id: "customer-1", firstName: "Мадина", lastName: "Ким", phone: "+77001234567",
  points: 20, visits: 2, level: "basic", company: "Dentline", companySlug: "dentline", logoUrl: "",
  portal: { loyaltyMode: "points" },
};
const wallet = {
  customerCode: "123456",
  level: { current: "basic", next: "basic", progress: 100, remaining: 0, nextMin: 0 },
  bonusValue: 200, referralCode: "test-referral", referralUrl: "",
  loyalty: { mode: "points", eligible: false, progress: 20, remaining: 0, target: 20, rewardTitle: "Подарок", balancePoints: 20, balanceValue: 200 },
  bonusExpiry: { amount: 0 }, nextReward: { title: "Подарок", remaining: 3 },
};

test("guest can find Telegram connection without automatic opt-in", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    const data: Record<string, unknown> = {
      "/customer/me": profile,
      "/customer/wallet": wallet,
      "/customer/history": [],
      "/customer/rewards": [],
      "/customer/telegram": { configured: true, linked: false, subscribed: false },
    };
    await route.fulfill({ json: { success: true, data: data[path] ?? {} } });
  });
  await page.goto("/customer");
  await page.getByRole("button", { name: "Настройки карты", exact: true }).click();
  await expect(page.getByRole("button", { name: "Добавить карту в Telegram" })).toBeVisible();
  await expect(page.getByText(/Предложения включаются только с вашего согласия/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await testInfo.attach("telegram-card-mobile", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
});

test("business sees Telegram as a separate campaign channel", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.context().addCookies([{ name: "tappix_access", value: "visual-test", url: testInfo.project.use.baseURL! }]);
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    const data: Record<string, unknown> = {
      "/session/context": { identity: { role: "company_owner", firstName: "Армат" }, workspaces: [] },
      "/auth/me": { role: "company_owner", firstName: "Армат" },
      "/workspaces": [],
      "/system/compatibility": { contractVersion: 1 },
      "/campaigns": [],
      "/campaign-automations": [],
      "/campaigns/delivery-status": { channel: "email", mode: "test", smtpReachable: true, telegramConfigured: true, emailEnabled: true, telegramEnabled: true },
    };
    await route.fulfill({ json: { success: true, data: data[path] ?? {} } });
  });
  await page.goto("/campaigns");
  await expect(page.getByText(/Telegram-бот подключён/)).toBeVisible();
  await page.getByRole("button", { name: "Новая рассылка" }).click();
  await page.locator('select[name="channel"]').selectOption("telegram");
  await expect(page.locator('input[name="messageCost"]')).toHaveValue("0");
  await testInfo.attach("telegram-campaign-mobile", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(375);
});
