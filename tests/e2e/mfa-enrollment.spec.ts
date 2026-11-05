import { expect, test } from "@playwright/test";

test("MFA enrollment returns to a clean login instead of opening admin with revoked cookies", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // This UI contract uses synthetic responses; backend revocation is covered
  // independently against disposable PostgreSQL and Redis fixtures.
  await page.route("**/api/v1/auth/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const data = path.endsWith("/login") ? { mfaSetupRequired: true }
      : path.endsWith("/setup") ? { secret: "TESTONLY", otpauthUri: "otpauth://totp/Test?secret=TESTONLY" }
      : { enabled: true, reauthenticationRequired: true };
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill("admin@example.test");
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Продолжить", exact: true }).click();
  await page.getByLabel("Код из приложения").fill("123456");
  await page.getByRole("button", { name: "Включить MFA и продолжить" }).click();
  await expect(page.getByRole("status")).toContainText("Войдите снова");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveValue("");
  await expect(page).toHaveURL(/\/login$/);
  expect(errors).toEqual([]);
  const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflowing).toBe(false);
  await page.screenshot({ path: testInfo.outputPath("mfa-reauthentication.png"), fullPage: true });
});
