import { expect, test } from "@playwright/test";

for (const locale of ["ru", "kk"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`homepage programs fit and respond in ${locale}/${theme}`, async ({ page }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem("tappix-marketing-locale", locale);
        localStorage.setItem("tappix-marketing-theme", theme);
      }, { locale, theme });
      await page.goto("/welcome");
      await page.getByRole("button", { name: locale === "ru" ? "Рус" : "Қаз", exact: true }).click();
      const scene = page.getByTestId("product-scene");
      const phone = page.getByTestId("hero-phone");
      const modes = locale === "ru" ? ["Визиты", "Бонусы", "Скидка"] : ["Келулер", "Бонустар", "Жеңілдік"];
      for (const [index, mode] of modes.entries()) {
        await scene.getByRole("button", { name: mode, exact: true }).click();
        await expect(scene.getByRole("button", { name: mode, exact: true })).toHaveAttribute("aria-pressed", "true");
        await expect.poll(() => phone.evaluate(element => {
          const screen = element.firstElementChild as HTMLElement;
          return screen.scrollHeight - screen.clientHeight;
        })).toBeLessThanOrEqual(1);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        if (index === 1) {
          await expect(phone.getByText("1 250", { exact: true })).toBeVisible();
          await scene.getByRole("button", { name: locale === "ru" ? "Начислить 250 бонусов" : "250 бонус есептеу" }).click();
          await expect(phone.getByText("1 500", { exact: true })).toBeVisible();
        }
        if (index === 2) {
          await scene.getByRole("button", { name: locale === "ru" ? "Применить скидку" : "Жеңілдікті қолдану" }).click();
          await expect(scene.getByRole("status")).toContainText("4 500 ₸");
        }
        await scene.screenshot({ path: testInfo.outputPath(`program-${index}.png`), animations: "disabled" });
      }
      await scene.getByRole("button", { name: modes[0], exact: true }).click();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: testInfo.outputPath("homepage.png"), animations: "disabled" });
      await expect(page.locator('footer a[href="/legal/privacy"]')).toHaveCount(1);
      expect(errors).toEqual([]);
    });
  }
}
