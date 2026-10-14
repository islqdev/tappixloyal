import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("program links and mobile deep links reveal terms without promising cash withdrawals", async ({ page }) => {
  const openDeepLink = async (id: string) => {
    // Exercise an external deep link, not a hash-only navigation during hydration.
    await page.goto("about:blank");
    await page.goto(`/welcome#${id}`);
  };
  await page.goto("/welcome");
  const features = page.getByRole("list", { name: "Возможности программы" });
  const hasFirstScreenLinks = await features.isVisible();
  for (const [label, id] of [["Кешбэк бонусами", "program-bonuses"], ["Подарки за визиты", "program-visits"], ["Скидки гостям", "program-discount"]]) {
    if (hasFirstScreenLinks) await features.getByRole("link", { name: label }).click();
    else await openDeepLink(id);
    await expect(page).toHaveURL(new RegExp(`#${id}$`));
    await expect(page.locator(`#${id}`)).toBeInViewport();
  }
  await expect(page.locator("#program-bonuses")).toContainText("250 бонусов. Не вывод денег на банковскую карту.");
  await page.getByRole("button", { name: "Қаз", exact: true }).click();
  if (hasFirstScreenLinks) await page.getByRole("link", { name: "Бонус түріндегі кешбэк", exact: true }).click();
  else await openDeepLink("program-bonuses");
  await expect(page.locator("#program-bonuses")).toBeInViewport();
  await expect(page.locator("#program-bonuses")).toContainText("250 бонус. Бұл банк картасына ақша аудару емес.");
});

test("public landing works without a session on desktop and mobile", async ({ page }, testInfo) => {
  await page.goto("/welcome");
  await expect(page.getByRole("heading", { name: "Tappix", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Попробовать без регистрации" })).toHaveAttribute("href", "/demo");
  await expect(page.locator("#budget")).toBeHidden();
  await expect(page.locator("#examples")).toBeHidden();
  const order = await page.locator('#wallet-title, #staff-title, #owner-title, #pricing-title, #final-title').evaluateAll(elements => elements.map(element => element.id));
  expect(order).toEqual(["wallet-title", "staff-title", "owner-title", "pricing-title", "final-title"]);
  const pricing = page.getByRole("region", { name: "Начните с одной точки" });
  await expect(pricing.getByText(/^9\s*900 ₸$/)).toBeVisible();
  await expect(pricing.getByText("от", { exact: true })).toBeVisible();
  await expect(page.getByText(/Start|Pro|Business|14\s*990|24\s*990/)).toHaveCount(0);
  await expect(page.getByText(/100 филиалов|50 000 клиентов|200 QR\/NFC/)).toHaveCount(0);

  const menu = page.getByRole("button", { name: "Открыть меню" });
  if (await menu.isVisible()) {
    await menu.click();
    await expect(page.getByRole("navigation", { name: "Навигация сайта" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("navigation", { name: "Навигация сайта" })).toBeHidden();
  }

  await expect(page.getByRole("button", { name: "Год", exact: true })).toHaveCount(0);
  await page.getByText("Клиенту нужен Telegram?", { exact: true }).click();
  await expect(page.getByText(/Telegram можно подключить позже/)).toBeVisible();

  const pilot = page.getByRole("region", { name: "Проверим программу на реальных визитах" });
  const link = pilot.getByRole("link", { name: "Написать в WhatsApp" });
  const url = new URL((await link.getAttribute("href"))!);
  expect(url.origin + url.pathname).toBe("https://wa.me/77086288609");
  expect(url.searchParams.get("text")).toContain("пилот Tappix");

  for (const img of await page.locator("img").all()) {
    if (!(await img.isVisible())) continue;
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate(element => {
      const image = element as HTMLImageElement;
      return image.complete && image.naturalWidth > 0;
    })).toBe(true);
  }

  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations).toEqual([]);
  await testInfo.attach("welcome", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
});

test("direct and footer links reveal collapsed details", async ({ page }) => {
  await page.goto("/welcome#budget");
  await expect(page.locator("#budget")).toBeVisible();
  await page.getByRole("link", { name: "Примеры программ", exact: true }).click();
  await expect(page.locator("#examples")).toBeVisible();
  await page.getByRole("link", { name: "Памятки", exact: true }).click();
  await expect(page.locator("#guides")).toBeVisible();
});
