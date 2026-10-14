import { expect, test, type Page, type Response } from "@playwright/test";
import { loginAsOwner } from "./helpers/session";

const dashboardResponse = (page: Page) => page.waitForResponse(response =>
  new URL(response.url()).pathname === "/api/v1/dashboard" && response.request().method() === "GET",
);

async function assertOverview(page: Page, response: Response) {
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.success).toBe(true);
  const { metrics, trend } = body.data;
  expect(Array.isArray(trend)).toBe(true);
  expect(trend.length).toBeGreaterThan(0);
  let total = 0;
  for (const day of trend) {
    expect(Number.isInteger(day.visits)).toBe(true);
    expect(day.visits).toBeGreaterThanOrEqual(0);
    total += day.visits;
  }
  expect(total).toBe(metrics.visits);
  const visits = page.locator("article.is-kpi").filter({ has: page.getByText("Посещения", { exact: true }) });
  await expect(visits.locator("strong")).toHaveText(String(total));
  const details = page.locator("details").filter({ has: page.getByText("Подробнее о бизнесе", { exact: true }) });
  if (!(await details.getAttribute("open") === "")) await page.getByText("Подробнее о бизнесе", { exact: true }).click();
  if (total > 0) {
    await expect(page.getByRole("img", { name: new RegExp(`Посещения по дням.*всего ${total},`) })).toBeVisible();
  } else {
    await expect(page.getByText("За этот период посещений нет", { exact: true })).toBeVisible();
  }
  await expect(page.getByText("Данные графика недоступны", { exact: true })).toHaveCount(0);
}

test("live overview KPI, daily series and chart agree across filters", async ({ page }) => {
  let response = dashboardResponse(page);
  await loginAsOwner(page);
  await assertOverview(page, await response);

  for (const period of ["Сегодня", "7 дней", "30 дней", "Месяц"]) {
    response = dashboardResponse(page);
    await page.getByRole("radio", { name: period, exact: true }).click();
    await assertOverview(page, await response);
  }

  const branches = page.getByRole("combobox", { name: "Филиал" });
  expect(await branches.locator("option").count(), "QA needs a branch to verify scoped visits").toBeGreaterThan(1);
  response = dashboardResponse(page);
  await branches.selectOption({ index: 1 });
  await assertOverview(page, await response);
});
