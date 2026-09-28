import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("public landing works without a session on desktop and mobile", async ({ page }, testInfo) => {
  await page.goto("/welcome");
  await expect(page.getByRole("heading", { name: "Tappix", exact: true })).toBeVisible();

  const menu = page.getByRole("button", { name: "Открыть меню" });
  if (await menu.isVisible()) {
    await menu.click();
    await expect(page.getByRole("navigation")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("navigation")).toBeHidden();
  }

  await page.getByRole("button", { name: "Год", exact: true }).click();
  await expect(page.getByText(/99\s*900 ₸/)).toBeVisible();
  await page.getByText("Клиенту нужен Telegram?", { exact: true }).click();
  await expect(page.getByText(/Telegram можно подключить позже/)).toBeVisible();

  const pilot = page.getByRole("region", { name: "Проверим программу на реальных визитах" });
  const link = pilot.getByRole("link", { name: "Написать в WhatsApp" });
  const url = new URL((await link.getAttribute("href"))!);
  expect(url.origin + url.pathname).toBe("https://wa.me/77086288609");
  expect(url.searchParams.get("text")).toContain("пилот Tappix");

  for (const img of await page.locator("img").all()) {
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
