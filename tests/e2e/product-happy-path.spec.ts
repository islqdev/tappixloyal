import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Response } from "@playwright/test";
import { loginAsOwner, registerCustomer } from "./helpers/session";
import type { AnalyticsSummary, Metric } from "../../apps/business/components/analytics-details";

const formatMetric = (value: number) => value.toLocaleString("ru-RU", { maximumFractionDigits: 1 });

async function analyticsData<T>(response: Response): Promise<T> {
  expect(response.ok(), `${response.status()} ${response.url()}`).toBe(true);
  const body = await response.json();
  expect(body.success).toBe(true);
  expect(body.data).toBeTruthy();
  return body.data as T;
}

function waitForAnalytics(page: Page, endpoint: string, period: string, branchId = "") {
  return page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === `/api/v1/analytics/${endpoint}` &&
      url.searchParams.get("period") === period &&
      (url.searchParams.get("branchId") || "") === branchId;
  });
}

async function expectMetric(page: Page, label: string, metric: Metric) {
  const card = page.getByRole("article", { name: label, exact: true });
  await expect(card).toBeVisible();
  await expect(card.locator("strong")).toHaveText(metric.state === "unavailable" || metric.value === null ? "—" : formatMetric(metric.value));
  await expect(card).toContainText(metric.scope === "branch" ? "Выбранный филиал" : "Вся компания");
  if (metric.state === "unavailable") await expect(card).toContainText("Недоступно");
}

async function expectSummary(page: Page, data: AnalyticsSummary) {
  await expect(page.getByRole("tabpanel", { name: "Сводка", exact: true }).getByRole("article")).toHaveCount(4);
  for (const [label, key] of [["Посещения", "visits"], ["Активные гости", "activeGuests"], ["Вернувшиеся гости", "returningGuests"], ["Новые регистрации", "newRegistrations"]] as const) {
    const metric = data.metrics[key];
    await expectMetric(page, label, metric);
    if (metric.state !== "unavailable" && metric.value !== null && metric.previous !== null) {
      const change = metric.previous === 0 ? null : (metric.value - metric.previous) / Math.abs(metric.previous) * 100;
      await expect(page.getByRole("article", { name: label, exact: true })).toContainText(change === null ? `Ранее: ${formatMetric(metric.previous)}` : `${change > 0 ? "+" : ""}${formatMetric(change)}% · ранее ${formatMetric(metric.previous)}`);
    }
  }
  const share = data.metrics.returningShare;
  await expect(page.getByRole("article", { name: "Вернувшиеся гости", exact: true })).toContainText(share.state === "unavailable" || share.value === null ? "Доля не рассчитана" : `${formatMetric(share.value)}% активных гостей`);
  expect(data.series.reduce((sum, day) => sum + day.visits, 0)).toBe(data.metrics.visits.value);
  expect(data.series.every(day => day.firstVisits + day.repeatVisits === day.visits)).toBe(true);
  await expect(page.getByTestId("analytics-workspace").getByRole("alert")).toHaveCount(0);
}

async function expectNoSeriousAccessibilityViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const blocking = results.violations;
  expect(blocking, blocking.map(item => `${item.id}: ${item.help}`).join("\n")).toEqual([]);
}

test("tenant owner can enter the workspace and navigate core tasks", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name.startsWith("mobile");
  await registerCustomer(page);
  await page.getByRole("button", { name: "Показать QR", exact: true }).click();
  const cashierDialog = page.getByRole("dialog", { name: "Покажите этот код сотруднику" });
  const customerCode = (await cashierDialog.getByText(/^\d{3} \d{3}$/).textContent())?.trim();
  expect(customerCode).toMatch(/^\d{3} \d{3}$/);

  await loginAsOwner(page);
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
  const summaryResponse = waitForAnalytics(page, "summary", "month");
  await page.getByRole("link", { name: "Аналитика", exact: true }).click();
  await expect(page).toHaveURL(/\/analytics/);
  const summary = await analyticsData<AnalyticsSummary>(await summaryResponse);
  await expect(page.getByRole("heading", { name: "Аналитика", exact: true })).toBeVisible();
  await expectSummary(page, summary);
  await expect(page.getByRole("heading", { name: "Динамика посещений" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Посещения по дням/ })).toBeVisible();
  await page.getByRole("button", { name: "Таблица посещений", exact: true }).click();
  const visitTable = page.getByRole("table", { name: "Посещения по дням", exact: true });
  await expect(visitTable.locator("tbody tr")).toHaveCount(summary.series.length);
  await expect(visitTable.locator("tbody td")).toHaveText(summary.series.flatMap(day => [day.firstVisits, day.repeatVisits, day.visits].map(formatMetric)));
  await expectNoSeriousAccessibilityViolations(page);

  const audienceResponse = waitForAnalytics(page, "audience", "month");
  await page.getByRole("tab", { name: "Клиенты", exact: true }).click();
  const audience = await analyticsData<{
    currentSegments: { atRiskGuests: Metric; frequentGuests: Metric; loyalGuests: Metric };
    topGuests: { customerId: string; firstName: string; lastName: string; visits: number }[];
    peakHours: { weekday: number; hour: number; visits: number }[];
  }>(await audienceResponse);
  await expectMetric(page, "Давно не возвращались", audience.currentSegments.atRiskGuests);
  await expectMetric(page, "Частые гости", audience.currentSegments.frequentGuests);
  await expectMetric(page, "Постоянные гости", audience.currentSegments.loyalGuests);
  if (audience.topGuests.length) {
    const top = page.getByRole("table", { name: "Топ гостей по посещениям", exact: true });
    await expect(top.locator("tbody tr")).toHaveCount(audience.topGuests.length);
    await expect(top.locator("tbody td")).toHaveText(audience.topGuests.map(guest => formatMetric(guest.visits)));
    await expect(top.locator("tbody th")).toHaveText(audience.topGuests.map(guest => [guest.firstName, guest.lastName].filter(Boolean).join(" ") || "Удалённый клиент"));
  } else await expect(page.getByText("За этот период посещений нет", { exact: true })).toBeVisible();
  if (audience.peakHours.length) {
    const hours = page.getByRole("table", { name: "Посещения по местному времени компании", exact: true });
    await expect(hours.locator("tbody tr")).toHaveCount(audience.peakHours.length);
    await expect(hours.locator("tbody td")).toHaveText(audience.peakHours.flatMap(bin => [`${String(bin.hour).padStart(2, "0")}:00`, formatMetric(bin.visits)]));
  } else await expect(page.getByText("Нет данных о времени посещений", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Результаты рассылок" })).toHaveAttribute("href", "/campaigns");
  await expect(page.getByRole("link", { name: "Результаты рекомендаций" })).toHaveAttribute("href", "/referrals");
  await expectNoSeriousAccessibilityViolations(page);

  if (summary.capabilities.bonusRewards) {
    await page.getByRole("tab", { name: "Бонусы и награды", exact: true }).click();
    await expectMetric(page, "Начислено бонусов", summary.metrics.bonusCredited);
    await expectMetric(page, "Списано бонусов", summary.metrics.bonusDebited);
    await expectMetric(page, "Использовано наград", summary.metrics.rewardsRedeemed);
    if (summary.capabilities.bonusBalance) {
      await expectMetric(page, "Баланс бонусов", summary.metrics.bonusBalance);
      await expect(page.getByRole("article", { name: "Баланс бонусов" })).toContainText("Сейчас");
    } else await expect(page.getByRole("article", { name: "Баланс бонусов" })).toHaveCount(0);
  } else await expect(page.getByRole("tab", { name: "Бонусы и награды", exact: true })).toHaveCount(0);
  if (!summary.capabilities.sales) await expect(page.getByRole("tab", { name: "Продажи", exact: true })).toHaveCount(0);

  await page.getByRole("tab", { name: "Сводка", exact: true }).click();
  const weekResponse = waitForAnalytics(page, "summary", "week");
  await page.getByLabel("Период аналитики").selectOption("week");
  const week = await analyticsData<AnalyticsSummary>(await weekResponse);
  await expect(page).toHaveURL(/period=week/);
  expect(week.series).toHaveLength(7);
  await expectSummary(page, week);
  const branchId = await page.getByLabel("Филиал аналитики").locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).find(Boolean));
  expect(branchId, "Seeded owner has an active branch for the staff flow").toBeTruthy();
  const branchResponse = waitForAnalytics(page, "summary", "week", branchId!);
  await page.getByLabel("Филиал аналитики").selectOption(branchId!);
  const branch = await analyticsData<AnalyticsSummary>(await branchResponse);
  expect(new URL(page.url()).searchParams.get("branchId")).toBe(branchId);
  expect(branch.scope).toEqual({ type: "branch", branchId });
  expect(branch.metrics.visits.scope).toBe("branch");
  expect(branch.metrics.newRegistrations.scope).toBe("company");
  await expectSummary(page, branch);
  await expectNoSeriousAccessibilityViolations(page);

  if (mobile) await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("link", { name: "Обслуживание", exact: true }).click();
  await expect(page).toHaveURL(/\/scanner/);
  await expect(page.getByRole("heading", { name: "Рабочее место сотрудника" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Сканировать QR" })).toBeEnabled();
  await expect(page.getByText("Нет активного филиала")).toHaveCount(0);
  await page.getByLabel(/Код клиента или телефон/).fill(customerCode!);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Клиент E2E" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Добавить посещение/ })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Начислить бонусы" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Списать бонусы" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(hasHorizontalOverflow).toBe(false);
});

test("customer opens the wallet and shows cashier QR with fallback code", async ({ page }) => {
  await registerCustomer(page);

  await expect(page.getByRole("button", { name: "Показать QR", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Показать QR", exact: true }).click();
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
  await expect(page.getByRole("button", { name: "Показать QR", exact: true })).toBeFocused();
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
  await expect(page.getByText(/из 4 шагов выполнено/)).toBeVisible();
  await expect(page.locator(".v2-metrics")).toBeHidden();
  await expectNoSeriousAccessibilityViolations(page);
});
