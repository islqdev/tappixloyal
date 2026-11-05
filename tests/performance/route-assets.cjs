const { chromium } = require("playwright");
const { readFileSync, mkdirSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

// Reuse the fixed visual fixtures. Never log in to a real tenant or call a live API.
const source = ts.transpileModule(readFileSync("tests/visual/fixtures.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const sandbox = { exports: {} };
vm.runInNewContext(source, sandbox);
const { fixtures } = sandbox.exports;

async function main() {
  const baseURL = process.env.PERF_BASE_URL ?? "http://127.0.0.1:19110";
  if (!["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname)) throw new Error("Local fixture server required");
  const output = resolve(process.env.PERF_ASSET_OUTPUT ?? "artifacts/performance/route-assets");
  mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ args: ["--disable-partial-raster"] });
  const results = [];
  try {
    for (const theme of ["light", "dark"]) {
      for (const width of [1440, 375]) {
        for (const path of ["/login", "/welcome", "/", "/loyalty", "/customers"]) {
          const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, reducedMotion: "reduce", locale: "ru-RU", timezoneId: "UTC" });
          try {
            const errors = [];
            await context.addCookies([{ name: "tappix_access", value: "visual-fixture-only", url: baseURL }]);
            await context.addInitScript(value => localStorage.setItem("tappix:theme", value), theme);
            await context.route("**/api/v1/**", async route => {
              const key = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "");
              if (!Object.hasOwn(fixtures, key)) errors.push(`Missing fixture: ${key}`);
              await route.fulfill({ json: { success: true, data: fixtures[key] ?? null } });
            });
            const page = await context.newPage();
            const assets = new Map();
            const bodies = [];
            page.on("response", response => {
              const path = new URL(response.url()).pathname;
              if (/\.(css|js)$/.test(path)) bodies.push(response.body().then(body => assets.set(path, body.length)));
            });
            page.on("pageerror", error => errors.push(error.name));
            await page.clock.setFixedTime(new Date("2026-08-31T12:00:00Z"));
            await page.coverage.startCSSCoverage();
            await page.goto(`${baseURL}${path}`, { waitUntil: "networkidle" });
            if (path === "/") await page.locator(".apple-bento").first().waitFor();
            if (path === "/loyalty") await page.locator(".apple-metrics-grid").waitFor();
            if (path === "/customers") await page.locator(".crm-pagination").waitFor();
            await page.evaluate(() => document.fonts.ready);
            const coverage = await page.coverage.stopCSSCoverage();
            await Promise.all(bodies);
            const metrics = await page.evaluate(() => {
              return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
            });
            const name = `${theme}-${width}-${path === "/" ? "overview" : path.slice(1)}`;
            await page.screenshot({ path: `${output}/${name}.png`, fullPage: true, animations: "disabled" });
            const jsDecodedBytes = [...assets].filter(([path]) => path.endsWith(".js")).reduce((sum, [, bytes]) => sum + bytes, 0);
            results.push({ name, path, ...metrics, jsDecodedBytes, cssDecodedBytes: coverage.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0), errors });
          } finally { await context.close(); }
        }
      }
    }
    writeFileSync(`${output}/metrics.json`, `${JSON.stringify(results, null, 2)}\n`);
    console.log(JSON.stringify(results, null, 2));
    if (results.some(item => item.errors.length || item.overflow)) process.exitCode = 1;
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
