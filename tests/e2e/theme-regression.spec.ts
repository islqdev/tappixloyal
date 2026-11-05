import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const dashboard = {
  period: { label: "30 дней", from: "2026-08-01", to: "2026-08-30" },
  metrics: { visits: 30, customers: 9, returning: 7, rewards: 2 },
  previous: { visits: 20, customers: 8, returning: 6, rewards: 1 },
  loyalty: { repeatRate: 35, redemptionRate: 20, closeToReward: 3, averageVisits: 2 },
  trend: Array.from({ length: 30 }, (_, i) => ({ date: `2026-08-${String(i + 1).padStart(2, "0")}`, value: 1, visits: 1, customers: 1, returning: 1, rewards: 0 })),
  customers: 24,
  onboarding: { program: true, reward: true, device: true, testCustomer: true, launched: true },
};

const fixtures: Record<string, unknown> = {
  "/session/context": { identity: { role: "company_owner", firstName: "Мадина", lastName: "Ким" }, workspaces: [] },
  "/auth/me": { role: "company_owner", firstName: "Мадина", lastName: "Ким" },
  "/workspaces": [],
  "/branches": [{ id: "1", name: "Главный", active: true }],
  "/settings/company": { name: "Dentline" },
  "/settings/guest-portal": {},
  "/loyalty/rules": { welcomeBonus: 0, pointsPerVisit: 20, birthdayBonus: 0, visitsForReward: 10, rewardName: "Подарок" },
  "/loyalty/inactive": { items: [] },
  "/reward-definitions": [],
  "/reward-rules": [],
};

function channel(value: number) {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: number[]) {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function rgb(value: string) {
  return [...value.matchAll(/[\d.]+/g)].slice(0, 3).map(match => Number(match[0]));
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 375]) {
    test(`key screens have readable ${theme} theme at ${width}px`, async ({ page }, testInfo) => {
      test.slow();
      await page.setViewportSize({ width, height: width === 375 ? 812 : 1000 });
      await page.context().addCookies([{ name: "tappix_access", value: "visual-test", url: testInfo.project.use.baseURL! }]);
      await page.addInitScript(saved => localStorage.setItem("tappix:theme", saved), theme);
      await page.route("**/api/v1/**", async route => {
        const url = new URL(route.request().url());
        const path = url.pathname.replace(/^\/api\/v1/, "");
        const data = path === "/system/compatibility" ? { contractVersion: 1 }
          : path === "/dashboard" ? dashboard
            : fixtures[path] ?? fixtures[path.replace(/\?.*$/, "")] ?? {};
        await route.fulfill({ json: { success: true, data } });
      });

      for (const [name, path, selector] of [
        ["overview", "/", ".apple-overview"],
        ["scanner", "/scanner", ".staff-lookup-screen"],
        ["loyalty", "/loyalty", ".loyalty-page-v11"],
      ]) {
        await page.goto(path);
        await expect(page.locator(selector)).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        await testInfo.attach(`${name}-${theme}-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

        const header = page.locator(`${selector} header`).first();
        if (await header.count()) {
          const colors = await header.evaluate(element => {
            const heading = element.querySelector("h1, h2, strong") ?? element;
            const foreground = getComputedStyle(heading).color;
            let surface: Element | null = heading;
            let background = "rgba(0, 0, 0, 0)";
            while (surface && (background === "rgba(0, 0, 0, 0)" || background === "transparent")) {
              background = getComputedStyle(surface).backgroundColor;
              surface = surface.parentElement;
            }
            return { foreground, background };
          });
          const [low, high] = [luminance(rgb(colors.foreground)), luminance(rgb(colors.background))].sort((a, b) => a - b);
          expect((high + 0.05) / (low + 0.05), `${name} header contrast ${JSON.stringify(colors)}`).toBeGreaterThanOrEqual(4.5);
        }

        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
        expect(axe.violations.filter(v => v.id === "color-contrast"), `${name}: ${JSON.stringify(axe.violations.filter(v => v.id === "color-contrast").map(v => v.nodes.map(n => n.target)))}`).toEqual([]);
      }
    });
  }
}
