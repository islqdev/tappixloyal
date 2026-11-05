import AxeBuilder from "@axe-core/playwright";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

test.use({ trace: "off", video: "off" });
test.skip(process.env.TAPPIX_LAUNCH_AUDIT !== "1", "Run on the isolated release-audit stack only.");

test("new visitors can navigate public pages on desktop and mobile", async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const origin = process.env.E2E_BASE_URL!;
  expect(origin).toBe("http://127.0.0.1:19188");
  const observations: unknown[] = [];
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, locale: "ru-RU", serviceWorkers: "block", reducedMotion: "reduce" });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error" && /Content Security Policy/i.test(message.text())) errors.push(message.text()); });
      try {
        for (const path of ["/", "/welcome", "/welcome/features", "/welcome/pricing", "/welcome/guests", "/welcome/help", "/demo", "/legal/privacy", "/legal/terms", "/legal/consent", "/legal/cookies", "/login", "/customer", "/join/invalid-audit-token"]) {
          errors.length = 0;
          const response = await page.goto(path);
          if (path === "/") await expect(page).toHaveURL(/\/welcome$/);
          if (path === "/login") {
            const home = page.getByRole("link", { name: "Tappix — на главную", exact: true });
            await expect(home).toBeVisible();
            await expect(home).toHaveAttribute("href", "/welcome");
          }
          if (path === "/join/invalid-audit-token") await expect(page.getByRole("link", { name: "Войти в свою карту" })).toBeVisible();
          await expect(page.locator("body")).toBeVisible();
          // Some pages keep legitimate background requests alive. Give them a
          // short settling window without letting one route consume the audit.
          await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
          const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
          const layout = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            headings: [...document.querySelectorAll("h1,h2")].map(node => node.textContent),
            links: [...document.querySelectorAll("a[href]")].map(node => ({ text: node.textContent?.trim(), href: node.getAttribute("href") })),
            text: document.body.innerText.slice(0, 12000),
            cameraAllowed: (document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy?.allowsFeature("camera"),
          }));
          const headers = Object.fromEntries(Object.entries(response?.headers() ?? {}).filter(([name]) =>
            ["content-security-policy", "permissions-policy", "x-frame-options", "x-content-type-options", "referrer-policy"].includes(name)));
          expect.soft(headers["content-security-policy"]).toContain("'nonce-");
          expect.soft(headers["permissions-policy"]).toContain("camera=(self)");
          const entry = { width, path, finalPath: new URL(page.url()).pathname, status: response?.status(), headers, ...layout,
            errors: [...errors], accessibility: audit.violations.map(item => ({ id: item.id, impact: item.impact, nodes: item.nodes.map(node => ({ target: node.target, summary: node.failureSummary })) })) };
          observations.push(entry);
          await page.screenshot({ path: testInfo.outputPath(`${width}-${path.replaceAll("/", "_") || "root"}.png`), fullPage: false });
          expect.soft(response?.status(), `${width} ${path}`).toBe(200);
          expect.soft(layout.overflow, `${width} ${path} overflow`).toBeLessThanOrEqual(1);
          expect.soft(errors, `${width} ${path} runtime errors`).toEqual([]);
          expect.soft(entry.accessibility, `${width} ${path} accessibility`).toEqual([]);
        }
      } finally { await context.close(); }
    }
  } finally {
    writeFileSync(resolve(process.env.TAPPIX_LAUNCH_EVIDENCE!, "new-user-pages.json"), JSON.stringify(observations, null, 2));
  }
});

test("anonymous access and invalid login fail without exposing business data", async ({ page, request }) => {
  test.setTimeout(180_000);
  for (const path of ["/api/v1/customers", "/api/v1/admin/activity", "/api/v1/auth/me", "/api/v1/session/context", "/api/v1/dashboard"]) {
    let response = await request.get(path);
    // Earlier browser cases share this isolated stack's real IP quota.
    // Wait for admission, then still require an authorization denial.
    if (response.status() === 429) {
      expect((await response.json()).error.code).toBe("RATE_LIMITED");
      const delay = Number(response.headers()["retry-after"]);
      expect(Number.isInteger(delay) && delay > 0 && delay <= 60).toBe(true);
      await new Promise(resolve => setTimeout(resolve, (delay + 1) * 1000));
      response = await request.get(path);
    }
    expect([401, 403]).toContain(response.status());
  }
  for (const path of ["/admin", "/analytics", "/customers", "/scanner", "/settings"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login(?:\?|$)/);
  }
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill("missing-account@audit.example.test");
  await page.getByLabel("Пароль", { exact: true }).fill("NotARealAccount!2026");
  await page.getByRole("button", { name: "Продолжить", exact: true }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("Неверный email или пароль");
  await page.getByRole("button", { name: "Забыли пароль?" }).click();
  await page.getByLabel("Email", { exact: true }).fill("missing-account@audit.example.test");
  await page.getByRole("button", { name: "Получить ссылку", exact: true }).click();
  await expect(page.locator("form").getByRole("status")).toContainText("Если аккаунт существует");
  writeFileSync(resolve(process.env.TAPPIX_LAUNCH_EVIDENCE!, "password-recovery.json"), JSON.stringify({
    text: await page.locator("form").innerText(),
  }, null, 2));
});

test("CSP allows framework scripts but blocks an untrusted inline script", async ({ page }) => {
  const response = await page.goto("/welcome");
  const policy = response!.headers()["content-security-policy"];
  const nonce = policy.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  const scripts = await page.locator("script:not([src])").evaluateAll(nodes => nodes.map(node => (node as HTMLScriptElement).nonce));
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.every(value => value === nonce)).toBe(true);
  // Simulate parser-inserted HTML, not a trusted script creating another script.
  await page.route("**/welcome?csp-probe", async route => {
    const original = await route.fetch();
    const body = (await original.text()).replace("</body>", "<script>document.documentElement.dataset.untrustedScript = 'executed'</script></body>");
    await route.fulfill({ response: original, body });
  });
  await page.goto("/welcome?csp-probe");
  expect(await page.evaluate(() => document.documentElement.dataset.untrustedScript)).toBeUndefined();
  await page.unroute("**/welcome?csp-probe");
  const next = await page.reload();
  expect(next!.headers()["content-security-policy"]).not.toEqual(policy);
  expect(await page.evaluate(() => (document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy?.allowsFeature("camera"))).toBe(true);
});
