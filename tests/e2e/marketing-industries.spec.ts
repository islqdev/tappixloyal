import { expect, test } from "@playwright/test";

for (const locale of ["ru", "kk"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`industry animation fits ${locale}/${theme}`, async ({ page }, testInfo) => {
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem("tappix-marketing-locale", locale);
        localStorage.setItem("tappix-marketing-theme", theme);
      }, { locale, theme });
      await page.goto("/welcome");
      await expect(page.locator("#product")).not.toHaveAttribute("open");
      const section = page.getByTestId("industries");
      await section.scrollIntoViewIfNeeded();
      const names = locale === "ru" ? ["Кофейня", "Пекарня", "Салон", "Автомойка"] : ["Кофехана", "Наубайхана", "Салон", "Көлік жуу"];
      const group = section.getByRole("group");
      const stage = page.getByTestId("industry-stage");
      const initialHeight = (await section.boundingBox())!.height;
      for (const [index, name] of names.entries()) {
        const button = group.getByRole("button").nth(index);
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "true");
        await expect(stage).toContainText(name);
        expect(Math.abs((await section.boundingBox())!.height - initialHeight)).toBeLessThanOrEqual(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      }
      await section.screenshot({ path: testInfo.outputPath("industries.png"), animations: "disabled" });
      await page.getByText(locale === "ru" ? "Подробнее о карте гостя" : "Қонақ картасы туралы толығырақ", { exact: true }).click();
      await expect(page.locator("#product")).toHaveAttribute("open");
      await expect(page.locator("#product img").first()).toBeVisible();
    });
  }
}

test("autoplay pauses and respects reduced motion", async ({ page }) => {
  await page.clock.install();
  await page.goto("/welcome");
  const section = page.getByTestId("industries");
  await section.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await expect(section).toHaveAttribute("data-playing", "true");
  const stage = page.getByTestId("industry-stage");
  const before = (await stage.textContent())!;
  await page.clock.fastForward(4500);
  await expect(stage).not.toHaveText(before);
  await section.getByRole("button", { name: "Приостановить смену заведений" }).click();
  const paused = (await stage.textContent())!;
  await page.clock.fastForward(9000);
  await expect(stage).toHaveText(paused);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(section).toHaveAttribute("data-playing", "false");
  await section.getByRole("button", { name: "Пекарня", exact: true }).click();
  await expect(stage).toContainText("Выпечка в подарок");
  expect(await stage.evaluate(element => getComputedStyle(element).animationName)).toBe("none");
});
