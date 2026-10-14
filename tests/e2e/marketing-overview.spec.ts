import { expect, test } from "@playwright/test";

for (const locale of ["ru", "kk"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`analytics screenshots in ${locale}/${theme}`, async ({ page, request }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem("tappix-marketing-locale", locale);
        localStorage.setItem("tappix-marketing-theme", theme);
      }, { locale, theme });
      await page.goto("/welcome");
      const preview = page.getByTestId("marketing-overview");
      await preview.scrollIntoViewIfNeeded();
      const image = preview.locator("img");
      const mobile = (page.viewportSize()?.width ?? 1440) <= 700;
      const checkImage = async (name: string) => {
        await expect.poll(() => image.evaluate((element: HTMLImageElement) =>
          element.complete && element.naturalWidth > 0 ? element.currentSrc : ""
        )).toContain(`${name}-${theme}.webp`);
      };
      await checkImage(mobile ? "mobile-metrics" : "desktop");
      await preview.screenshot({ path: testInfo.outputPath("overview.png"), animations: "disabled" });
      const link = preview.getByRole("link");
      await expect(link).toHaveAttribute("href", `/marketing/overview-v2/full-${theme}.webp`);
      const response = await request.get(`/marketing/overview-v2/full-${theme}.webp`);
      expect(response.ok()).toBeTruthy();
      expect(response.headers()["content-type"]).toContain("image/webp");
      if (mobile) {
        const height = (await preview.boundingBox())!.height;
        const chart = preview.getByRole("button", { name: locale === "ru" ? "График посещений" : "Келулер кестесі" });
        await chart.click();
        await expect(chart).toHaveAttribute("aria-pressed", "true");
        await checkImage("mobile-chart");
        expect(Math.abs((await preview.boundingBox())!.height - height)).toBeLessThanOrEqual(1);
        await preview.screenshot({ path: testInfo.outputPath("chart.png"), animations: "disabled" });
      } else {
        await expect(preview.getByRole("group")).toBeHidden();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      await expect(page.locator('footer a[href="/legal/privacy"]')).toHaveCount(1);
      expect(errors).toEqual([]);
    });
  }
}
