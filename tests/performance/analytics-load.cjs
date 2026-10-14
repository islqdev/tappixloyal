const { chromium } = require("playwright");
const { writeFileSync } = require("node:fs");

// Use an isolated production build; never output session data.
async function main() {
  const base = process.env.E2E_BASE_URL;
  const email = process.env.E2E_OWNER_EMAIL;
  const password = process.env.E2E_OWNER_PASSWORD;
  if (!base || !email || !password) throw new Error("Set E2E_BASE_URL, E2E_OWNER_EMAIL and E2E_OWNER_PASSWORD for an isolated fixture");
  const browser = await chromium.launch();
  const results = [];
  try {
    for (const width of [1440, 375]) {
      for (let run = 0; run < 3; run++) {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        try {
          const login = await context.request.post(`${base}/api/v1/auth/login`, { data: { email, password } });
          if (!login.ok()) throw new Error(`Fixture login failed: ${login.status()}`);
          const page = await context.newPage();
          const apiRequests = [], errors = [];
          page.on("pageerror", error => errors.push(error.name));
          page.on("request", request => {
            const url = new URL(request.url());
            if (url.pathname.startsWith("/api/v1/")) apiRequests.push(url.pathname);
          });
          await page.coverage.startCSSCoverage();
          const start = performance.now();
          await page.goto(`${base}/analytics`);
          await page.getByRole("heading", { name: "Посещения", exact: true }).waitFor();
          const metricsReadyMs = Math.round(performance.now() - start);
          await page.waitForTimeout(1200);
          const coverage = await page.coverage.stopCSSCoverage();
          const cssBytes = coverage.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0);
          const cssUsedBytes = coverage.reduce((sum, item) => sum + item.ranges.reduce((n, range) => n + Buffer.byteLength(item.text.slice(range.start, range.end)), 0), 0);
          const layout = await page.evaluate(() => ({
            scroll: document.documentElement.scrollWidth,
            viewport: document.documentElement.clientWidth,
            cssTransferBytes: performance.getEntriesByType("resource").filter(item => item.name.includes(".css")).reduce((sum, item) => sum + item.transferSize, 0),
          }));
          results.push({ width, run, metricsReadyMs, apiRequests, cssBytes, cssUsedBytes, layout, errors });
        } finally { await context.close(); }
      }
    }
    if (process.env.PERF_OUTPUT) writeFileSync(process.env.PERF_OUTPUT, JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
