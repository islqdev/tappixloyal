import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  for (const locale of ["ru", "kk"]) {
    test(`hero reward celebration: ${theme}, ${locale}`, async ({ page }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(({ theme, locale }) => {
        localStorage.setItem("tappix-marketing-theme", theme);
        localStorage.setItem("tappix-marketing-locale", locale);
      }, { theme, locale });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto("/welcome");
      const scene = page.getByTestId("product-scene");
      const add = scene.getByRole("button", { name: locale === "ru" ? "Добавить пробный визит" : "Сынақ келуін қосу" });
      await add.click();
      await expect(page.getByTestId("guest-confetti")).toHaveCount(0);
      await add.click();
      const confetti = page.getByTestId("guest-confetti");
      await expect(confetti.locator("i")).toHaveCount(54);
      await expect(page.getByText(locale === "ru" ? "Цель достигнута!" : "Мақсатқа жеттіңіз!")).toBeVisible();
      const notice = page.getByRole("status").filter({ hasText: locale === "ru" ? "Цель достигнута!" : "Мақсатқа жеттіңіз!" });
      const opacities = await notice.evaluate(element => {
        const animations = element.getAnimations();
        return animations.flatMap(animation => {
          animation.pause();
          return [0, 120, 240].map(time => {
            animation.currentTime = time;
            return getComputedStyle(element).opacity;
          });
        });
      });
      expect(opacities.length).toBeGreaterThan(0);
      expect(opacities.every(value => value === "1")).toBe(true);
      expect(await confetti.evaluate(el => el.parentElement === document.body)).toBe(true);
      const particle = confetti.locator("i").first();
      const y = await particle.evaluate(el => el.getBoundingClientRect().y);
      await expect.poll(() => particle.evaluate(el => el.getBoundingClientRect().y)).toBeGreaterThan(y + 12);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`celebration-${theme}-${locale}.png`) });
      await expect(confetti).toHaveCount(0, { timeout: 5000 });
      await scene.getByRole("button", { name: locale === "ru" ? "Повторить пример карты" : "Карта үлгісін қайталау" }).click();
      await add.click(); await add.click();
      await expect(confetti).toBeVisible();
      expect(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("tappix:guest-celebration:")))).toBe(false);
      expect(errors).toEqual([]);
    });
  }
}

test("standalone demo uses a quiet reward announcement with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/demo");
  const add = page.getByRole("button", { name: "Засчитать демо-визит" });
  await add.click(); await add.click();
  await expect(page.getByText("Цель достигнута!")).toBeVisible();
  await expect(page.getByTestId("guest-confetti")).toHaveCount(0);
  await page.getByRole("button", { name: "Выдать награду" }).click();
  await expect(page.getByText("Цель достигнута!")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Выдать награду" })).toBeDisabled();
});
