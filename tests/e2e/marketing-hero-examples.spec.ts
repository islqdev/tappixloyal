import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("clean hero keeps the product visible and the mobile navigation clear", async ({ page }, testInfo) => {
  await page.goto("/welcome");
  await expect(page.getByTestId("hero-example-cashback")).toHaveCount(0);
  await expect(page.getByTestId("hero-example-reward")).toHaveCount(0);
  for (const language of ["Рус", "Қаз"]) {
    await page.getByRole("button", { name: language, exact: true }).click();
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await page.locator("header > button").first().click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const scene = await page.getByTestId("product-scene").boundingBox();
      expect(scene!.y).toBeLessThan(page.viewportSize()!.height - 70);
      await expect(page.locator('main a[href="/demo"]').first()).toBeInViewport();
      // The outer shell includes protruding side buttons; only screen content must fit.
      expect(await page.getByTestId("hero-phone").locator(":scope > div").first().evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath(`home-${language}-${theme}.png`) });
    }
    await page.locator("header > button").first().click();
  }
  if (page.viewportSize()!.width <= 760) {
    const nav = page.locator("nav").last();
    await expect(nav).toBeVisible();
    const bounds = await nav.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    await expect(nav.locator('[aria-current="page"]')).toHaveAttribute("href", "/welcome");
  }
});

for (const section of ["features", "pricing", "guests", "help"]) {
  test(`${section}: independent page, responsive footer and saved preferences`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/welcome");
    await page.locator(`footer a[href="/welcome/${section}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/welcome/${section}$`));
    await expect(page.locator("main h1")).toHaveCount(1);
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.getByTestId("product-scene")).toHaveCount(0);
    for (const locale of ["Рус", "Қаз"]) {
      await page.getByRole("button", { name: locale, exact: true }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(page.locator('footer a[aria-current="page"]')).toHaveAttribute("href", `/welcome/${section}`);
      const brokenAnchors = await page.locator('a[href^="#"]').evaluateAll(links => links.map(a => a.getAttribute("href")!).filter(href => href.length > 1 && !document.getElementById(href.slice(1))));
      expect(brokenAnchors).toEqual([]);
    }
    await page.locator("header > button").first().click();
    await page.reload();
    await expect(page.locator('[data-marketing-theme]')).toHaveAttribute("data-marketing-theme", "dark");
    await expect(page.getByRole("button", { name: "Қаз", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()).violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`${section}-top.png`) });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.screenshot({ path: testInfo.outputPath(`${section}-footer.png`) });
    const lastLink = page.locator("footer a").last();
    await expect(lastLink).toBeInViewport();
    if (page.viewportSize()!.width <= 760) {
      const linkBox = await lastLink.boundingBox();
      const navBox = await page.locator("nav").last().boundingBox();
      expect(linkBox!.y + linkBox!.height).toBeLessThan(navBox!.y);
    }
    await page.locator('footer a[href="/welcome"]').click();
    await expect(page).toHaveURL(/\/welcome$/);
    await expect(page.locator('[data-marketing-theme]')).toHaveAttribute("data-marketing-theme", "dark");
    expect(errors).toEqual([]);
  });
}
