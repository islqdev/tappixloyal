import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:19088";
assert(["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname), "Capture only a local preview");
const output = fileURLToPath(new URL("../../apps/business/public/marketing/overview-v2/", import.meta.url));
await mkdir(output, { recursive: true });

// Render the real application with fixed public demo data. Never read a tenant's API.
const visits = [8, 11, 9, 14, 13, 19, 16, 10, 12, 9, 15, 18, 21, 17, 11, 14, 12, 16, 19, 24, 18, 13, 16, 14, 18, 21, 27, 22, 16, 19];
const trend = visits.map((value, index) => ({
  date: new Date(Date.UTC(2026, 8, 9 + index)).toISOString().slice(0, 10),
  visits: value,
  customers: [2, 3, 1, 4, 2, 5, 3][index % 7],
  returning: Math.round(value * 0.55),
  rewards: [0, 1, 0, 2, 1, 3, 1][index % 7],
}));
const metrics = Object.fromEntries(["visits", "customers", "returning", "rewards"].map(key => [key, trend.reduce((sum, day) => sum + day[key], 0)]));
const identity = { role: "company_owner", firstName: "Мадина", lastName: "" };
const workspaces = [{ id: "marketing-demo", name: "Кофейня Лист", slug: "demo-cafe", role: "company_owner", plan: "", current: true }];
const fixtures = {
  "/system/compatibility": { contractVersion: 1 },
  "/session/context": { identity, workspaces },
  "/auth/me": identity,
  "/workspaces": workspaces,
  "/branches": [{ id: "demo-cafe", name: "Кофейня Лист", active: true }],
  "/dashboard": {
    period: { label: "30 дней", from: "2026-09-09", to: "2026-10-08" },
    metrics,
    previous: { visits: 401, customers: 73, returning: 223, rewards: 28 },
    loyalty: { repeatRate: 55, redemptionRate: 68, closeToReward: 12, averageVisits: 3.6 },
    trend, customers: 128,
    onboarding: { program: true, reward: true, device: true, testCustomer: true, launched: true },
  },
};

const browser = await chromium.launch();
try {
  for (const theme of ["light", "dark"]) {
    for (const mobile of [false, true]) {
      const page = await browser.newPage({ viewport: mobile ? { width: 430, height: 1000 } : { width: 1440, height: 1160 }, deviceScaleFactor: 2, reducedMotion: "reduce", timezoneId: "Asia/Almaty" });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.context().addCookies([{ name: "tappix_access", value: "marketing-fixture-only", url: baseURL }]);
      await page.addInitScript(value => localStorage.setItem("tappix:theme", value), theme);
      await page.clock.setFixedTime(new Date("2026-10-08T10:00:00Z"));
      await page.route("**/*", async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(baseURL).origin) { errors.push(`External request: ${url.origin}`); return route.abort(); }
        if (!url.pathname.startsWith("/api/")) return route.continue();
        const path = url.pathname.replace(/^\/api\/v1/, "");
        if (request.method() !== "GET" || !Object.hasOwn(fixtures, path)) {
          errors.push(`Unexpected API request: ${request.method()} ${path}`);
          return route.abort();
        }
        return route.fulfill({ json: { success: true, data: fixtures[path] } });
      });
      await page.goto(baseURL);
      await page.getByRole("region", { name: "Основные показатели" }).waitFor();
      await page.getByText("Подробнее о бизнесе", { exact: true }).click();
      await page.getByRole("heading", { name: "Посещения по дням", exact: true }).waitFor();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map(image => image.decode()));
      });
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.equal(await page.locator(".apple-overview [role=alert]").count(), 0);
      assert.match(await page.locator(".is-hero footer").innerText(), new RegExp(`Всего ${metrics.visits}`));
      await page.mouse.move(0, 0);
      const save = async (name, buffer) => {
        const info = await sharp(buffer).webp({ quality: 92 }).toFile(`${output}/${name}-${theme}.webp`);
        console.log(`${name}-${theme}.webp ${info.width}x${info.height} ${info.size} bytes`);
      };
      if (mobile) {
        await save("mobile-metrics", await page.getByRole("region", { name: "Основные показатели" }).screenshot({ animations: "disabled" }));
        await save("mobile-chart", await page.locator(".is-hero").screenshot({ animations: "disabled" }));
      } else {
        await page.evaluate(() => window.scrollTo(0, 0));
        await save("full", await page.screenshot({ fullPage: true, animations: "disabled" }));
        const main = await page.locator(".product-main").boundingBox();
        const chart = await page.locator(".is-hero").boundingBox();
        assert(main && chart);
        await save("desktop", await page.screenshot({ animations: "disabled", clip: { x: main.x, y: 0, width: main.width, height: chart.y + chart.height + 16 } }));
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
} finally { await browser.close(); }
