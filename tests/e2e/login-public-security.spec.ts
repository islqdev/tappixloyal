import { expect, test } from "@playwright/test";

test("public pages render after the security dependency update", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const path of ["/welcome", "/demo", "/legal/privacy", "/login"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    await expect(page.locator("h1:visible, h2:visible").first()).toBeVisible();
    await expect.poll(() => page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

test("MFA prompt does not disclose a development bypass", async ({ page }, testInfo) => {
  await page.route("**/api/v1/auth/login", route => route.fulfill({
    json: { success: true, data: { mfaRequired: true, mfaChallenge: "synthetic-challenge" } },
  }));
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill("owner@example.test");
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Продолжить", exact: true }).click();
  await expect(page.getByLabel("Код подтверждения")).toBeVisible();
  const prompt = page.locator("form").getByRole("alert");
  await expect(prompt).toContainText("приложения-аутентификатора");
  await expect(prompt).not.toContainText(/000000|локальной версии/);
  await testInfo.attach("mfa-prompt", { body: await page.screenshot(), contentType: "image/png" });
});
