const { chromium } = require("playwright");
const { mkdirSync, writeFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");

const KIB = 1024;
const PROFILE = {
  name: "weak-android-slow-network",
  viewport: { width: 390, height: 844 },
  cpuSlowdownMultiplier: 4,
  network: {
    latencyMs: 150,
    downloadKbps: 1600,
    uploadKbps: 750,
  },
};

function assertSafeBaseURL(value) {
  const url = new URL(value);
  const localHosts = new Set(["127.0.0.1", "localhost", "::1"]);
  if (!localHosts.has(url.hostname) && process.env.ALLOW_REMOTE_PERF !== "1") {
    throw new Error("Refusing to throttle a remote target. Set ALLOW_REMOTE_PERF=1 only for an authorized test environment.");
  }
  return url.origin;
}

async function applyWeakDeviceProfile(page) {
  const session = await page.context().newCDPSession(page);
  await session.send("Network.enable");
  await session.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: PROFILE.network.latencyMs,
    downloadThroughput: (PROFILE.network.downloadKbps * KIB) / 8,
    uploadThroughput: (PROFILE.network.uploadKbps * KIB) / 8,
    connectionType: "cellular3g",
  });
  await session.send("Emulation.setCPUThrottlingRate", { rate: PROFILE.cpuSlowdownMultiplier });
  return session;
}

async function installWebVitalsObservers(page) {
  await page.addInitScript(() => {
    window.__tappixPerformance = { cls: 0, lcp: 0, longTasks: 0, longestTask: 0 };
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.__tappixPerformance.lcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__tappixPerformance.cls += entry.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        window.__tappixPerformance.longTasks += 1;
        window.__tappixPerformance.longestTask = Math.max(window.__tappixPerformance.longestTask, entry.duration);
      }
    }).observe({ type: "longtask", buffered: true });
  });
}

async function collectPageMetrics(page, wallReadyMs, apiRequests, failedRequests, httpErrors, pageErrors) {
  await page.waitForTimeout(1000);
  return page.evaluate(({ wallReadyMs, apiRequests, failedRequests, httpErrors, pageErrors }) => {
    const navigation = performance.getEntriesByType("navigation")[0];
    const resources = performance.getEntriesByType("resource");
    const vitals = window.__tappixPerformance ?? {};
    return {
      wallReadyMs,
      domContentLoadedMs: Math.round(navigation?.domContentLoadedEventEnd ?? 0),
      loadEventMs: Math.round(navigation?.loadEventEnd ?? 0),
      lcpMs: Math.round(vitals.lcp ?? 0),
      cls: Number((vitals.cls ?? 0).toFixed(4)),
      longTasks: vitals.longTasks ?? 0,
      longestTaskMs: Math.round(vitals.longestTask ?? 0),
      transferBytes: Math.round(resources.reduce((sum, entry) => sum + (entry.transferSize || 0), 0)),
      resourceCount: resources.length,
      largestResources: resources
        .map(entry => ({ path: new URL(entry.name).pathname, type: entry.initiatorType, bytes: entry.transferSize || 0 }))
        .sort((left, right) => right.bytes - left.bytes)
        .slice(0, 5),
      apiRequests,
      failedRequests,
      httpErrors,
      pageErrors,
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  }, { wallReadyMs, apiRequests, failedRequests, httpErrors, pageErrors });
}

async function measureScenario(browser, baseURL, scenario, credentials) {
  const context = await browser.newContext({
    viewport: PROFILE.viewport,
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  try {
    if (scenario.authenticated) {
      const response = await context.request.post(`${baseURL}/api/v1/auth/login`, { data: credentials });
      if (!response.ok()) throw new Error(`Fixture login failed with HTTP ${response.status()}`);
      const body = await response.json();
      if (!body?.success) throw new Error("Fixture login was rejected");
      if (body?.data?.mfaRequired || body?.data?.mfaSetupRequired) {
        throw new Error("Weak-device harness requires a non-MFA test owner; production accounts are not supported");
      }
    }

    const page = await context.newPage();
    const apiRequests = [];
    const failedRequests = [];
    const httpErrors = [];
    const pageErrors = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/v1/")) apiRequests.push(`${request.method()} ${url.pathname}`);
    });
    page.on("requestfailed", request => {
      if (!request.failure()?.errorText.includes("ERR_ABORTED")) failedRequests.push(new URL(request.url()).pathname);
    });
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/api/v1/") && response.status() >= 400) {
        httpErrors.push({ method: response.request().method(), path: url.pathname, status: response.status() });
      }
    });
    page.on("pageerror", error => pageErrors.push(error.name));
    await applyWeakDeviceProfile(page);
    await installWebVitalsObservers(page);

    const startedAt = performance.now();
    await page.goto(`${baseURL}${scenario.path}`, { waitUntil: "domcontentloaded" });
    await scenario.ready(page);
    const wallReadyMs = Math.round(performance.now() - startedAt);
    const metrics = await collectPageMetrics(page, wallReadyMs, apiRequests, failedRequests, httpErrors, pageErrors);
    return { name: scenario.name, path: scenario.path, ...metrics };
  } finally {
    await context.close();
  }
}

async function measureLogin(browser, baseURL, credentials) {
  const context = await browser.newContext({
    viewport: PROFILE.viewport,
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    const apiRequests = [];
    const failedRequests = [];
    const httpErrors = [];
    const pageErrors = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/v1/")) apiRequests.push(`${request.method()} ${url.pathname}`);
    });
    page.on("requestfailed", request => {
      if (!request.failure()?.errorText.includes("ERR_ABORTED")) failedRequests.push(new URL(request.url()).pathname);
    });
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/api/v1/") && response.status() >= 400) {
        httpErrors.push({ method: response.request().method(), path: url.pathname, status: response.status() });
      }
    });
    page.on("pageerror", error => pageErrors.push(error.name));
    await applyWeakDeviceProfile(page);
    await installWebVitalsObservers(page);
    await page.goto(`${baseURL}/login`, { waitUntil: "domcontentloaded" });
    // The login timing starts after the form is interactive. Otherwise an
    // intentionally slow client could exercise the browser's native fallback
    // instead of the React submit handler.
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Email", { exact: true }).fill(credentials.email);
    await page.locator('input[name="password"]').fill(credentials.password);
    await page.evaluate(() => {
      window.__tappixPerformance = { cls: 0, lcp: 0, longTasks: 0, longestTask: 0 };
    });

    const startedAt = performance.now();
    const [loginResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/v1/auth/login") && response.request().method() === "POST"),
      page.getByRole("button", { name: /Продолжить|Войти|Sign in/i }).click(),
    ]);
    const loginBody = await loginResponse.json();
    if (!loginResponse.ok() || !loginBody?.success) {
      throw new Error(`Fixture login failed with HTTP ${loginResponse.status()}`);
    }
    if (loginBody?.data?.mfaRequired || loginBody?.data?.mfaSetupRequired) {
      throw new Error("Weak-device harness requires a non-MFA test owner; production accounts are not supported");
    }
    await page.waitForURL(url => !url.pathname.endsWith("/login"));
    await page.locator(".product-shell, .founder-shell").first().waitFor();
    const wallReadyMs = Math.round(performance.now() - startedAt);
    const metrics = await collectPageMetrics(page, wallReadyMs, apiRequests, failedRequests, httpErrors, pageErrors);
    // LCP is a document-navigation metric and is not reset by the client-side
    // route transition after login. Reporting the login page's LCP here would
    // be misleading.
    metrics.lcpMs = null;
    return { name: "login-to-dashboard", path: "/login", ...metrics };
  } finally {
    await context.close();
  }
}

async function main() {
  const baseURL = assertSafeBaseURL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:19088");
  const credentials = process.env.E2E_OWNER_EMAIL && process.env.E2E_OWNER_PASSWORD
    ? { email: process.env.E2E_OWNER_EMAIL, password: process.env.E2E_OWNER_PASSWORD }
    : null;
  const browser = await chromium.launch();
  try {
    const scenarios = [
      {
        name: "public-welcome",
        path: "/welcome",
        ready: page => page.getByRole("heading", { name: /Tappix/i }).first().waitFor(),
      },
      {
        name: "public-login",
        path: "/login",
        ready: page => page.getByRole("button", { name: /Продолжить|Войти|Sign in/i }).waitFor(),
      },
    ];
    if (credentials) {
      scenarios.push(
        {
          name: "owner-overview",
          path: "/",
          authenticated: true,
          ready: async page => {
            await page.locator(".apple-overview-skeleton").waitFor({ state: "detached" });
            await page.locator(".apple-bento").first().waitFor();
          },
        },
        {
          name: "owner-analytics",
          path: "/analytics",
          authenticated: true,
          ready: page => page.getByRole("heading", { name: "Посещения", exact: true }).waitFor(),
        },
      );
    }

    const results = [];
    for (const scenario of scenarios) results.push(await measureScenario(browser, baseURL, scenario, credentials));
    if (credentials) results.push(await measureLogin(browser, baseURL, credentials));

    const report = {
      generatedAt: new Date().toISOString(),
      target: baseURL,
      profile: PROFILE,
      authenticatedScenarios: Boolean(credentials),
      results,
    };
    const output = resolve(process.env.PERF_OUTPUT ?? "artifacts/performance/weak-device.json");
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    console.log(`Weak-device report written to ${output}`);
    for (const result of results) {
      const lcp = result.lcpMs == null ? "n/a" : `${result.lcpMs}ms`;
      const errors = result.pageErrors.length + result.failedRequests.length + result.httpErrors.length;
      console.log(`${result.name}: ready=${result.wallReadyMs}ms, LCP=${lcp}, transfer=${result.transferBytes}B, API=${result.apiRequests.length}, errors=${errors}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
