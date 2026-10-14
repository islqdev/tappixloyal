import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`budget result stays readable in ${theme}`, async ({ page }, testInfo) => {
    await page.goto("/welcome");
    if (theme === "dark") await page.getByRole("button", { name: "Включить тёмную тему" }).click();
    await page.getByText("Посчитать бюджет", { exact: true }).click();
    const budget = page.locator("#budget");
    const result = budget.getByRole("status");
    const number = result.locator("strong");
    await expect(number).toHaveText("34");
    // A number must occupy one line even when the adjacent explanation is long.
    const geometry = await number.evaluate(element => ({
      height: element.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(element).lineHeight),
    }));
    expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight + 2);
    await expect(result).toContainText("34 визита");
    await budget.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -100));
    await budget.screenshot({ path: testInfo.outputPath(`budget-${theme}.png`) });
    await budget.getByText("Как считаем", { exact: true }).click();
    await expect(budget.getByText(/Округляем вверх/)).toBeVisible();
    await page.locator("#budget-contribution").fill("0");
    await expect(result).toContainText("Укажите сумму больше нуля");
    await expect(number).toHaveCount(0);
    await page.locator("#budget-contribution").fill("0.01");
    await page.locator("#budget-rewards").fill("100000000");
    await expect(number).toBeVisible();
    expect(await number.evaluate(element => element.getBoundingClientRect().height <= parseFloat(getComputedStyle(element).lineHeight) + 2)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator("#budget-contribution").fill("1000");
    await page.locator("#budget-rewards").fill("0");
    await expect(result).toContainText("10 визитов");
    const accessibility = await new AxeBuilder({ page }).include("#budget").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(accessibility.violations).toEqual([]);
  });
}
