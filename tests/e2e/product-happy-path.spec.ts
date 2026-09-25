import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function expectNoSeriousAccessibilityViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const blocking = results.violations;
  expect(blocking, blocking.map(item => `${item.id}: ${item.help}`).join("\n")).toEqual([]);
}

test("tenant owner can enter the workspace and navigate core tasks", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.startsWith("mobile");
  await page.goto("/customer?company=dentline");
  await page.getByRole("button", { name: /^(Войти по резервному коду|У меня есть PIN-код)$/ }).click();
  await page.getByLabel("Телефон").fill("+7 700 333 33 33");
  await page.getByLabel(/^(Резервный код|PIN-код)$/).fill("1234");
  await page.getByRole("button", { name: "Открыть карту" }).click();
  await page.getByRole("button", { name: /Показать карту на кассе/ }).click();
  const cashierDialog = page.getByRole("dialog", { name: "Покажите этот код сотруднику" });
  const customerCode = (await cashierDialog.getByText(/^\d{3} \d{3}$/).textContent())?.trim();
  expect(customerCode).toMatch(/^\d{3} \d{3}$/);

  await page.goto("/login");
  await page.getByLabel("Email").fill("armat@tappix.kz");
  await page.locator('input[name="password"]').fill("Tappix2026!");
  await page.getByRole("button", { name: /^(Войти|Продолжить|Войти в кабинет)$/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (!mobile) {
    const shellAlignment = await page.evaluate(() => {
      const sidebar = document.querySelector(".product-sidebar")?.getBoundingClientRect();
      const main = document.querySelector(".product-main")?.getBoundingClientRect();
      return sidebar && main ? Math.abs(sidebar.right - main.left) : 999;
    });
    expect(shellAlignment).toBeLessThanOrEqual(1);
  }
  await expect(page.getByRole("heading", { name: "Обзор" })).toBeVisible();

  if (mobile) await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("link", { name: "Программа лояльности", exact: true }).click();
  await expect(page).toHaveURL(/\/loyalty/);
  await expect(page.getByRole("heading", { name: "Программа лояльности" })).toBeVisible();

  // Secondary operational pages remain deep-linkable but no longer overload
  // the owner's primary sidebar.
  await page.goto("/reports");
  await expect(page).toHaveURL(/\/reports/);
  await expect(page.getByRole("heading", { name: "Регулярные отчёты" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Создать/ }).first()).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  await page.goto("/risk-center");
  await expect(page).toHaveURL(/\/risk-center/);
  await expect(page.getByRole("heading", { name: "Проверка операций" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Операции, которые нужно проверить" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  if (mobile) await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("link", { name: "Аналитика", exact: true }).click();
  await expect(page).toHaveURL(/\/analytics/);
  await expect(page.getByRole("heading", { name: "Результат программы" })).toBeVisible();
  await expect(page.getByText("Возвращаются ли клиенты?")).toBeVisible();
  await expect(page.getByText("Работают ли рекомендации?")).toBeVisible();
  await expect(page.getByText(/к прошлому периоду|Недостаточно данных для сравнения|Новый результат за период|Без изменений/).first()).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  if (mobile) await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("link", { name: "Staff Mode", exact: true }).click();
  await expect(page).toHaveURL(/\/scanner/);
  await expect(page.getByRole("heading", { name: "Рабочее место сотрудника" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Сканировать QR" })).toBeEnabled();
  await expect(page.getByText("Нет активного филиала")).toHaveCount(0);
  await page.getByLabel(/Код клиента или телефон/).fill(customerCode!);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Мадина Тест" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Добавить посещение/ })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Начислить бонусы" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Списать бонусы" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(hasHorizontalOverflow).toBe(false);
});

test("customer opens the wallet and shows cashier QR with fallback code", async ({ page }) => {
  await page.goto("/customer?company=dentline");
  await page.getByRole("button", { name: /^(Войти по резервному коду|У меня есть PIN-код)$/ }).click();
  await page.getByLabel("Телефон").fill("+7 700 333 33 33");
  await page.getByLabel(/^(Резервный код|PIN-код)$/).fill("1234");
  await page.getByRole("button", { name: "Открыть карту" }).click();

  await expect(page.getByRole("button", { name: /Показать карту на кассе/ })).toBeVisible();
  await page.getByRole("button", { name: /Показать карту на кассе/ }).click();
  const dialog = page.getByRole("dialog", { name: "Покажите этот код сотруднику" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/^(КОД КЛИЕНТА|ИЛИ ПРОДИКТУЙТЕ КОД)$/)).toBeVisible();
  await expect(dialog.getByText(/^\d{3} \d{3}$/)).toBeVisible();
  const copyCode = dialog.getByRole("button", { name: /Скопировать код/ });
  const closeDialog = dialog.getByRole("button", { name: "Закрыть" });
  await expect(copyCode).toBeVisible();
  await expect(closeDialog).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(copyCode).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(closeDialog).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: /Показать карту на кассе/ })).toBeFocused();
  await expectNoSeriousAccessibilityViolations(page);
  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(hasHorizontalOverflow).toBe(false);
});

test("new business sees guided setup instead of empty metrics", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("owner@docmed.kz");
  await page.locator('input[name="password"]').fill("DocMed2026!");
  await page.getByRole("button", { name: /^(Войти|Продолжить|Войти в кабинет)$/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Подготовьте программу к первому гостю" })).toBeVisible();
  await expect(page.getByText(/из 5 шагов выполнено/)).toBeVisible();
  await expect(page.locator(".v2-metrics")).toBeHidden();
  await expectNoSeriousAccessibilityViolations(page);
});
