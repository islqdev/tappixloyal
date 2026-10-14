import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"] as const) {
  test(`expanded landing interactions and accessibility in ${theme}`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    const writes: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/v1/**", route => {
      if (route.request().method() !== "GET") writes.push(route.request().url());
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ success: false }) });
    });
    await page.goto("/welcome");
    if (theme === "dark") await page.getByRole("button", { name: "Включить тёмную тему" }).click();
    await expect(page.locator("[data-marketing-theme]")).toHaveAttribute("data-marketing-theme", theme);
    await page.getByText("Подробнее о программе", { exact: true }).click();
    await page.getByText("Пример результата рассылки", { exact: true }).click();
    await page.getByText("Посчитать бюджет", { exact: true }).click();
    await page.getByText("Памятки для запуска", { exact: true }).click();
    await page.getByText("Подробнее о карте гостя", { exact: true }).click();
    await expect(page.getByRole("img", { name: /Экран карты Tappix/ })).toBeVisible();
    await expect(page.getByTestId("hero-phone")).toBeVisible();
    await expect(page.getByTestId("hero-phone")).toContainText("Кофе в подарок");
    await expect(page.getByRole("button", { name: "Показать QR в примере" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Меньше ручной работы. Больше ясности." })).toBeVisible();
    const campaign = page.getByRole("region", { name: "Сообщение отправлено. А гости пришли?" });
    await campaign.getByRole("button", { name: "14 дней" }).click();
    await expect(campaign.getByText("27", { exact: true })).toBeVisible();
    await expect(campaign.getByText("Демонстрационные данные")).toBeVisible();
    await campaign.getByRole("button", { name: "7 дней" }).click();
    await expect(campaign.getByText("19", { exact: true })).toBeVisible();
    await campaign.screenshot({ path: testInfo.outputPath(`campaign-${theme}.png`) });
    await page.getByRole("region", { name: "Меньше ручной работы. Больше ясности." }).screenshot({ path: testInfo.outputPath(`comparison-${theme}.png`) });
    const cashier = page.getByRole("region", { name: "Пример рабочего места сотрудника" });
    await cashier.getByRole("button", { name: "Отметить визит в примере" }).click();
    await expect(cashier.getByRole("status")).toContainText("5 из 6 посещений");
    await expect(cashier.getByRole("button", { name: "Визит отмечен" })).toBeDisabled();
    await cashier.getByRole("button", { name: "Повторить пример кассы" }).click();
    await expect(cashier.getByRole("status")).toContainText("4 из 6 посещений");
    const menu = page.getByRole("button", { name: "Открыть меню" });
    if (await menu.isVisible()) {
      await menu.click();
      await expect(page.getByRole("navigation", { name: "Навигация сайта" }).getByRole("link", { name: "Как работает" })).toHaveAttribute("href", "/welcome/features");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("navigation", { name: "Навигация сайта" })).toBeHidden();
    }
    const example = page.getByRole("region", { name: "Одна понятная награда. Свои условия." });
    await example.getByRole("button", { name: "Автомойка", exact: true }).click();
    await expect(example.getByLabel("Название подарка")).toHaveValue("Дополнительный уход");
    await example.getByRole("button", { name: "Добавить пробный визит" }).click();
    await expect(example.getByRole("status")).toHaveText("Награда доступна в примере");
    await example.getByRole("button", { name: "Сбросить пример" }).click();
    await expect(example.getByRole("status")).toHaveText("4 из 5 посещений");
    await example.getByLabel("Название подарка").fill("Очень длинное название подарка для проверки переноса на маленьком экране");
    const budget = page.getByRole("region", { name: "Сколько визитов покроют расходы?" });
    await expect(budget.getByRole("status")).toContainText("34");
    await budget.getByLabel("Сколько остаётся с визита, ₸").fill("0");
    await expect(budget.getByRole("status")).toContainText("Укажите сумму больше нуля");
    await budget.getByLabel("Сколько остаётся с визита, ₸").fill("1000");
    await budget.getByLabel("Бюджет наград в месяц, ₸").fill("0");
    await expect(budget.getByRole("status")).toContainText("10");
    await expect(page.getByRole("button", { name: "Год", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Начните с одной точки" }).getByText(/^9\s*900 ₸$/)).toBeVisible();
    await page.locator("#guides summary").filter({ hasText: "Как выбрать первую награду" }).click();
    await expect(page.getByText("Посчитайте себестоимость, а не цену в меню.", { exact: false })).toBeVisible();
    await page.locator("#faq summary").filter({ hasText: "Что будет при смене телефона?" }).click();
    await expect(page.getByText(/Доступ можно восстановить через заранее подключённый/)).toBeVisible();
    for (const link of await page.locator('a[href^="https://wa.me/"]').all()) {
      expect(new URL((await link.getAttribute("href"))!).pathname).toBe("/77086288609");
    }
    await page.locator("img").evaluateAll(images => images.forEach(image => { image.loading = "eager"; }));
    for (const img of await page.locator("img").all()) {
      // The wide reward card is hidden in the compact mobile composition.
      if (await img.isVisible()) await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations, JSON.stringify(axe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, message: n.failureSummary })) })))).toEqual([]);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
    await testInfo.attach(`welcome-${theme}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    for (const section of ["examples", "budget", "pricing"]) {
      await testInfo.attach(`${section}-${theme}`, { body: await page.locator(`#${section}`).screenshot(), contentType: "image/png" });
    }
    await page.reload();
    await expect(page.locator("[data-marketing-theme]")).toHaveAttribute("data-marketing-theme", theme);
  });
}

test("tablet and wide layouts keep navigation and hero within the viewport", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [768, 959, 960, 1024, 1100, 1101, 1920]) {
    await page.setViewportSize({ width, height: 1024 });
    await page.goto("/welcome");
    await page.evaluate(() => document.fonts.ready);
    const navigation = page.getByRole("navigation", { name: "Навигация сайта" });
    const menu = page.getByRole("button", { name: "Открыть меню" });
    await expect(menu).toBeHidden();
    if (await menu.isVisible()) {
      await menu.click();
      await expect(navigation).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(navigation).toBeHidden();
    } else {
      await expect(navigation).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "Попробовать без регистрации" })).toBeInViewport();
    await expect(page.getByTestId("product-scene")).toBeInViewport();
    expect(await page.getByTestId("hero-phone").evaluate(element => element.getBoundingClientRect().top)).toBeLessThan(570);
    for (const language of ["Қаз", "Рус"]) {
      await page.getByRole("button", { name: language, exact: true }).click();
      const header = page.locator("header");
      expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      const overlap = await header.evaluate(element => {
        const controls = [...element.querySelectorAll("a,button")].filter(item => item.getBoundingClientRect().width > 0);
        return controls.some((item, i) => controls.slice(i + 1).some(other => {
          const a = item.getBoundingClientRect(), b = other.getBoundingClientRect();
          return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        }));
      });
      expect(overlap).toBe(false);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await testInfo.attach(`tablet-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
});
