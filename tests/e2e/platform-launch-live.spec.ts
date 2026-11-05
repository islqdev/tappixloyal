import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { devices, expect, test, type Page, type Response } from "@playwright/test";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.skip(process.env.TAPPIX_LAUNCH_LIVE !== "isolated", "Explicit private-stack opt-in is required.");

test("isolated live guest, staff, owner and MFA admin reconcile visits and rewards", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "This test creates its own mobile guest and desktop staff, owner and admin contexts.");
  test.setTimeout(process.env.TAPPIX_LAUNCH_AUDIT === "1" ? 480_000 : 240_000);
  const origin = process.env.E2E_BASE_URL;
  const run = process.env.TAPPIX_LAUNCH_RUN ?? "";
  const postgres = process.env.TAPPIX_LAUNCH_PG ?? "";
  if (origin !== "http://127.0.0.1:19188" || !/^tappix-launch-live-[0-9a-f-]{36}$/.test(run) || postgres !== `${run}-postgres`) {
    throw new Error("Use infrastructure/scripts/platform-launch-live.mjs; shared and production targets are forbidden.");
  }
  const sql = (statement: string) => {
    try {
      return execFileSync("docker", ["exec", "-i", postgres, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "launch_live", "-d", "launch_live"],
        { input: statement, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 15_000 }).trim();
    } catch { throw new Error("Private fixture SQL failed; SQL and credentials suppressed."); }
  };
  const ownership = execFileSync("docker", ["inspect", "--format", '{{index .Config.Labels "tappix.qa.launch-live"}}|{{range $key, $value := .HostConfig.Tmpfs}}{{$key}}{{end}}', postgres], { encoding: "utf8" }).trim();
  expect(ownership.split("|")[0]).toBe(run);
  expect(ownership.split("|")[1]).toBe("/var/lib/postgresql/data");
  const network = JSON.parse(execFileSync("docker", ["network", "inspect", run], { encoding: "utf8" }))[0];
  expect(network.Internal).toBe(true);
  expect(network.Labels["tappix.qa.launch-live"]).toBe(run);
  // All SQL values below are generated UUIDs/hex or fixed fixture constants.
  const company = randomUUID(), branch = randomUUID(), employee = randomUUID(), ownerID = randomUUID(), platform = randomUUID();
  const definition = randomUUID(), rewardRule = randomUUID(), token = randomBytes(24).toString("hex");
  const password = randomBytes(24).toString("hex");
  const tag = company.slice(0, 8), companyName = `TEST Launch ${tag}`;
  const staffEmail = `staff-${tag}@example.test`, ownerEmail = `owner-${tag}@example.test`, platformEmail = `platform-${tag}@example.test`;
  const mfaBytes = randomBytes(20);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...mfaBytes].map(byte => byte.toString(2).padStart(8, "0")).join("");
  const mfaSecret = bits.match(/.{5}/g)!.map(chunk => alphabet[parseInt(chunk, 2)]).join("");
  const totp = () => {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const digest = createHmac("sha1", mfaBytes).update(counter).digest();
    return ((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
  };
  sql(`BEGIN;
    INSERT INTO companies(id,name,slug) VALUES('${company}','${companyName}','test-launch-${tag}');
    INSERT INTO branches(id,company_id,name,address) VALUES('${branch}','${company}','TEST Counter','TEST only');
    INSERT INTO users(id,company_id,branch_id,first_name,email,password_hash,role) VALUES
      ('${employee}','${company}','${branch}','TEST Employee','${staffEmail}',crypt('${password}',gen_salt('bf',10)),'employee'),
      ('${ownerID}','${company}','${branch}','TEST Owner','${ownerEmail}',crypt('${password}',gen_salt('bf',10)),'company_owner');
    INSERT INTO company_memberships(company_id,user_id,role,status) VALUES
      ('${company}','${employee}','staff','active'),
      ('${company}','${ownerID}','owner','active');
    INSERT INTO users(id,first_name,email,password_hash,role,mfa_secret,mfa_enabled,mfa_enabled_at) VALUES
      ('${platform}','TEST Platform','${platformEmail}',crypt('${password}',gen_salt('bf',10)),'super_admin','${mfaSecret}',true,now());
    INSERT INTO subscriptions(company_id,plan_code,status,current_period_ends_at) VALUES('${company}','start','active',now()+interval '30 days');
    INSERT INTO company_modules(company_id,module_code,enabled) SELECT '${company}',code,true FROM modules WHERE code IN ('core','crm','loyalty','analytics');
    INSERT INTO devices(company_id,branch_id,kind,name,token) VALUES('${company}','${branch}','qr','TEST Join','${token}');
    INSERT INTO company_settings(company_id,branding) VALUES('${company}','{"guestPortal":{"loyaltyMode":"stamps","stampsTarget":6,"stampReward":"TEST Coffee","welcomeTitle":"TEST Launch","primaryColor":"#2563EB"}}');
    INSERT INTO loyalty_rules(company_id,name,event_type,actions) VALUES('${company}','TEST Visit Points','visit_created','{"amount":20}');
    INSERT INTO reward_definitions(id,company_id,name,reward_type,repeatable) VALUES('${definition}','${company}','TEST Coffee','gift',true);
    INSERT INTO reward_rules(id,company_id,definition_id,event_type,threshold,progress_mode) VALUES('${rewardRule}','${company}','${definition}','visit_created',6,'repeat');
    UPDATE company_settings SET loyalty_reward_definition_id='${definition}',loyalty_reward_rule_id='${rewardRule}' WHERE company_id='${company}';
    COMMIT;`);

  const guestContext = await browser.newContext({ ...devices["Pixel 5"], viewport: { width: 390, height: 844 }, baseURL: origin, locale: "ru-RU", serviceWorkers: "block" });
  const staffContext = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, locale: "ru-RU", serviceWorkers: "block" });
  const ownerContext = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, locale: "ru-RU", serviceWorkers: "block" });
  const adminContext = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, locale: "ru-RU", serviceWorkers: "block" });
  const errors: string[] = [], outbound: string[] = [], stages: string[] = [];
  const evidence: Record<string, unknown> = { run, companyId: company, companyName, stages };
  const contexts = [guestContext, staffContext, ownerContext, adminContext];
  for (const context of contexts) {
    // A network boundary, never a response mock. Every application request reaches the real backend.
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      outbound.push(url.origin);
      return route.abort("blockedbyclient");
    });
    context.on("page", page => page.on("pageerror", error => errors.push(error.name)));
  }
  async function data(response: Response) {
    expect(response.ok(), `Backend status for ${new URL(response.url()).pathname}`).toBe(true);
    return (await response.json()).data;
  }
  function response(page: Page, path: string, method = "GET") {
    return page.waitForResponse(r => new URL(r.url()).pathname === `/api/v1${path}` && r.request().method() === method);
  }
  async function login(page: Page, email: string, role: "staff" | "owner" | "platform" = "staff") {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.locator('input[name="password"]').fill(password);
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    if (role === "platform") {
      await page.getByLabel("Код подтверждения", { exact: true }).fill(totp());
      await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    }
    await expect(page).toHaveURL(role === "platform" ? /\/admin$/ : role === "owner" ? /\/$/ : /\/scanner$/);
  }
  async function noOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  try {
    const guest = await guestContext.newPage(), staff = await staffContext.newPage(), owner = await ownerContext.newPage(), admin = await adminContext.newPage();
    await guest.goto(`/join/${token}`);
    await guest.getByRole("button", { name: "Получить карту", exact: true }).click();
    await guest.getByLabel("Имя", { exact: true }).fill("TEST Guest");
    await guest.getByLabel("Телефон", { exact: true }).fill("+77000000001");
    await guest.getByRole("checkbox", { name: /Принимаю/ }).check();
    await guest.getByRole("checkbox", { name: /Согласен/ }).check();
    const registrationResponse = response(guest, "/customer/register", "POST");
    await guest.getByRole("button", { name: "Получить карту", exact: true }).click();
    const registration = await data(await registrationResponse);
    expect(registration.created).toBe(true);
    const customer = registration.customerId as string;
    expect(customer).toMatch(/^[0-9a-f-]{36}$/);
    evidence.customerId = customer;
    await expect(guest).toHaveURL(/\/customer$/);
    await expect(guest.getByRole("button", { name: "Показать QR", exact: true })).toBeVisible();
    await guest.reload();
    await expect(guest.getByRole("button", { name: "Показать QR", exact: true })).toBeVisible();
    await noOverflow(guest);
    await guest.screenshot({ path: testInfo.outputPath("mobile-card.png"), fullPage: true });
    stages.push("mobile registration and persistent actual card");
    await guest.getByRole("button", { name: "Показать QR", exact: true }).click();
    const dialog = guest.getByRole("dialog", { name: "Покажите этот код сотруднику" });
    await expect(dialog.locator("svg").first()).toBeVisible();
    const code = (await dialog.getByText(/^\d{3} \d{3}$/).textContent())!.trim();
    await guest.getByRole("button", { name: "Закрыть", exact: true }).click();

    await login(staff, staffEmail);
    async function lookup() {
      await staff.getByLabel(/Код клиента или телефон/).fill(code);
      const pending = response(staff, "/staff/customers/lookup", "POST");
      await staff.getByRole("button", { name: "Найти", exact: true }).click();
      const found = await data(await pending);
      expect(found.id).toBe(customer);
      await expect(staff.getByRole("heading", { name: "TEST Guest", exact: true })).toBeVisible();
      return found;
    }
    expect((await lookup()).totalVisits).toBe(0);
    let visit: any;
    for (let number = 1; number <= 6; number += 1) {
      const visitResponse = response(staff, "/visits", "POST");
      await staff.getByRole("button", { name: /Добавить посещение/ }).click();
      visit = await data(await visitResponse);
      expect(visit.totalVisits).toBe(number);
      expect(visit.pointsAdded).toBe(20);
      await expect(staff.locator(".staff-success-state")).toBeVisible();
      if (number < 6) {
        sql(`UPDATE visits SET created_at=created_at-interval '1 day' WHERE id='${visit.id}';`);
        await staff.getByRole("button", { name: "Следующий клиент", exact: true }).click();
        expect((await lookup()).totalVisits).toBe(number);
      }
    }
    await staff.screenshot({ path: testInfo.outputPath("employee-visit.png"), fullPage: true });
    stages.push("employee scanner records six valid visits across a cycle");
    await staff.getByRole("button", { name: "Следующий клиент", exact: true }).click();
    const afterVisit = await lookup();
    expect(afterVisit.totalVisits).toBe(6);
    expect(afterVisit.totalPoints).toBe(120);
    expect(afterVisit.rewards).toHaveLength(1);
    expect(afterVisit.rewards[0].status).toBe("available");
    const rewardId = afterVisit.rewards[0].id as string;
    await staff.getByRole("button", { name: /Использовать награду/ }).click();
    const redeemResponse = response(staff, `/rewards/${rewardId}/redeem`, "POST");
    await staff.getByRole("alertdialog").getByRole("button", { name: "Использовать", exact: true }).click();
    await data(await redeemResponse);
    await expect(staff.locator(".staff-success-state")).toContainText("использована");
    await noOverflow(staff);
    await staff.screenshot({ path: testInfo.outputPath("employee-reward.png"), fullPage: true });
    stages.push("earned reward redeemed by employee");
    const meResponse = response(guest, "/customer/me");
    await guest.reload();
    const me = await data(await meResponse);
    expect(me.id).toBe(customer);
    expect(me.visits).toBe(6);
    expect(me.points).toBe(120);
    await expect(guest.getByText("Награда получена", { exact: true })).toBeVisible();
    await expect(guest.getByText("Новый цикл начат автоматически", { exact: true })).toBeVisible();

    async function ownerDashboard(pending: Promise<Response>) {
      const dashboard = await data(await pending);
      expect(dashboard.metrics).toEqual({ visits: 6, customers: 1, returning: 0, rewards: 1 });
      expect(dashboard.loyalty).toMatchObject({ repeatRate: 100, redemptionRate: 100, averageVisits: 6 });
      expect(dashboard.onboarding.launched).toBe(true);
      expect(dashboard.latestCustomers).toHaveLength(1);
      expect(dashboard.latestCustomers[0]).toMatchObject({ id: customer, points: 120 });
      expect(dashboard.latestVisits).toHaveLength(5);
      expect(dashboard.latestVisits[0]).toMatchObject({ id: visit.id, points: 20, branch: "TEST Counter" });
      expect(dashboard.trend.reduce((sum: number, day: { visits: number }) => sum + day.visits, 0)).toBe(6);
      await expect(owner.getByRole("heading", { name: "Обзор", exact: true })).toBeVisible();
      const metrics = owner.getByRole("region", { name: "Основные показатели", exact: true });
      await expect(metrics.getByRole("article")).toHaveCount(4);
      for (const [label, value] of [["Посещения", "6"], ["Новые гости", "1"], ["Награды", "1"], ["Вернувшиеся гости", "0"]]) {
        await expect(metrics.getByRole("article").filter({ has: owner.getByText(label, { exact: true }) }).locator("strong")).toHaveText(value);
      }
      return dashboard;
    }
    const dashboardLoginResponse = response(owner, "/dashboard");
    await login(owner, ownerEmail, "owner");
    await ownerDashboard(dashboardLoginResponse);
    const sessionContextResponse = response(owner, "/session/context");
    const dashboardReloadResponse = response(owner, "/dashboard");
    await owner.reload();
    await expect(owner).toHaveURL(/\/$/);
    expect((await data(await sessionContextResponse)).identity).toMatchObject({ sub: ownerID, companyId: company, role: "company_owner", aud: "business" });
    const dashboard = await ownerDashboard(dashboardReloadResponse);
    await noOverflow(owner);
    await owner.screenshot({ path: testInfo.outputPath("owner-dashboard.png"), fullPage: true });
    evidence.ownerDashboard = { metrics: dashboard.metrics, loyalty: dashboard.loyalty };
    stages.push("owner UI login, persistent owner identity and reconciled dashboard");

    const summaryResponse = response(owner, "/analytics/summary");
    await owner.getByRole("link", { name: "Аналитика", exact: true }).click();
    await expect(owner).toHaveURL(/\/analytics$/);
    const summary = await data(await summaryResponse);
    expect(summary.scope).toEqual({ type: "company", branchId: null });
    expect(summary.period.timezone).toBe("Asia/Almaty");
    expect(summary.capabilities).toMatchObject({ bonusRewards: true, bonusBalance: true });
    for (const [key, value] of Object.entries({
      visits: 6, activeGuests: 1, returningGuests: 0, newRegistrations: 1,
      bonusCredited: 120, bonusDebited: 0, rewardsRedeemed: 1, bonusBalance: 120,
    })) {
      expect(summary.metrics[key]).toMatchObject({ value, scope: "company", state: value === 0 ? "no_data" : "ready" });
    }
    expect(summary.series.reduce((sum: number, day: { visits: number }) => sum + day.visits, 0)).toBe(6);
    expect(summary.series.reduce((sum: number, day: { firstVisits: number }) => sum + day.firstVisits, 0)).toBe(1);
    expect(summary.series.reduce((sum: number, day: { repeatVisits: number }) => sum + day.repeatVisits, 0)).toBe(5);
    await expect(owner.getByRole("heading", { name: "Аналитика", exact: true })).toBeVisible();
    const summaryPanel = owner.getByRole("tabpanel", { name: "Сводка", exact: true });
    await expect(summaryPanel.getByRole("article")).toHaveCount(4);
    for (const [label, value] of [["Посещения", "6"], ["Активные гости", "1"], ["Вернувшиеся гости", "0"], ["Новые регистрации", "1"]]) {
      await expect(summaryPanel.getByRole("article", { name: label, exact: true }).locator("strong")).toHaveText(value);
    }
    await noOverflow(owner);
    await owner.screenshot({ path: testInfo.outputPath("owner-analytics.png"), fullPage: true });
    await owner.getByRole("tab", { name: "Бонусы и награды", exact: true }).click();
    const bonusPanel = owner.getByRole("tabpanel", { name: "Бонусы и награды", exact: true });
    await expect(bonusPanel.getByRole("article")).toHaveCount(4);
    for (const [label, value] of [["Начислено бонусов", "120"], ["Списано бонусов", "0"], ["Использовано наград", "1"], ["Баланс бонусов", "120"]]) {
      await expect(bonusPanel.getByRole("article", { name: label, exact: true }).locator("strong")).toHaveText(value);
    }
    await expect(owner.getByTestId("analytics-workspace").getByRole("alert")).toHaveCount(0);
    await noOverflow(owner);
    await owner.screenshot({ path: testInfo.outputPath("owner-rewards.png"), fullPage: true });
    evidence.ownerAnalytics = summary.metrics;
    stages.push("owner analytics UI/API reconciles visit, registration, redeemed reward and bonus balance");

    await login(admin, platformEmail, "platform");
    await expect(admin.getByRole("heading", { name: "Обзор", exact: true })).toBeVisible();
    await admin.getByRole("navigation", { name: "Данные платформы" }).getByRole("button", { name: "Компании", exact: true }).click();
    const overviewResponse = admin.waitForResponse(r => new URL(r.url()).pathname === `/api/v1/admin/companies/${company}/overview`);
    await admin.getByRole("button", { name: companyName, exact: true }).click();
    const companyOverview = await data(await overviewResponse);
    expect(companyOverview.metrics).toEqual({ guests: 1, staff: 2, branches: 1, visitsToday: 1 });
    expect(companyOverview.capacity).toHaveLength(5);
    expect(companyOverview.recentVisits).toHaveLength(6);
    await expect(admin.getByRole("heading", { level: 2, name: companyName, exact: true })).toBeVisible();
    await expect(admin.getByRole("region", { name: "Тариф и лимиты компании" })).toContainText("Гости");
    await noOverflow(admin);
    await admin.screenshot({ path: testInfo.outputPath("platform-company.png"), fullPage: true });
    evidence.platformCompany = companyOverview.metrics;
    stages.push("platform MFA login and one-screen company overview");

    for (const [kind, name] of [["guests", "Гости"], ["staff", "Сотрудники"], ["visits", "Посещения"]]) {
      const pending = admin.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname === "/api/v1/admin/directory" && url.searchParams.get("kind") === kind && url.searchParams.get("companyId") === company;
      });
      await admin.getByRole("navigation", { name: "Разделы компании" }).getByRole("button", { name, exact: true }).click();
      const directory = await data(await pending);
      const expectedRows = kind === "staff" ? 2 : 1;
      expect(directory.total).toBe(expectedRows);
      expect(directory.items).toHaveLength(expectedRows);
      for (const item of directory.items) expect(item.companyId).toBe(company);
      if (kind === "guests") expect(directory.items[0]).toMatchObject({ id: customer, visits: 6, points: 120 });
      if (kind === "staff") {
        expect(directory.items).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: `${company}:${employee}`, email: staffEmail, role: "staff", status: "active" }),
          expect.objectContaining({ id: `${company}:${ownerID}`, email: ownerEmail, role: "owner", status: "active" }),
        ]));
        await expect(admin.getByRole("table")).toContainText("TEST Owner");
      }
      if (kind === "visits") expect(directory.items[0]).toMatchObject({ id: visit.id, customerId: customer, points: 20, branch: "TEST Counter" });
      await expect(admin.getByRole("table").locator("tbody tr")).toHaveCount(expectedRows);
      await expect(admin.getByRole("table")).toContainText(kind === "staff" ? "TEST Employee" : "TEST Guest");
    }
    stages.push("platform guest, employee and visit directory rows");
    const persisted = JSON.parse(sql(`SELECT json_build_object(
      'guests',(SELECT count(*) FROM customers WHERE company_id='${company}'),
      'visits',(SELECT count(*) FROM visits WHERE company_id='${company}' AND reversed_at IS NULL),
      'employeeVisits',(SELECT count(*) FROM visits WHERE company_id='${company}' AND employee_id='${employee}'),
      'rewards',(SELECT count(*) FROM customer_rewards WHERE company_id='${company}' AND status='redeemed' AND redeemed_by='${employee}'),
      'points',(SELECT total_points FROM customers WHERE company_id='${company}' AND id='${customer}'));`));
    expect(persisted).toEqual({ guests: 1, visits: 6, employeeVisits: 6, rewards: 1, points: 120 });
    evidence.persisted = persisted;
    if (process.env.TAPPIX_LAUNCH_AUDIT === "1") {
      evidence.registrationEvent = JSON.parse(sql(`SELECT properties FROM customer_events WHERE company_id='${company}' AND customer_id='${customer}' AND event_type='customer.registered' LIMIT 1`));
      expect(evidence.registrationEvent).toMatchObject({ legalVersion: "2026-09-14-draft-1", consent: true, termsAccepted: true, purpose: "loyalty_membership" });
      expect(Number.isNaN(Date.parse((evidence.registrationEvent as { acceptedAt: string }).acceptedAt))).toBe(false);
      const pages: unknown[] = [], failures: string[] = [], serverErrors: string[] = [];
      owner.on("pageerror", error => failures.push(error.message));
      owner.on("console", message => { if (message.type() === "error" && /Content Security Policy/i.test(message.text())) failures.push(message.text()); });
      owner.on("response", response => { if (response.status() >= 500) serverErrors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
      for (const width of [1440, 360, 390, 430]) {
        await owner.setViewportSize({ width, height: 900 });
        for (const path of ["/", "/onboarding", "/customers", `/customers/${customer}`, "/loyalty", "/analytics", "/campaigns", "/scanner", "/employees", "/branches", `/branches/${branch}`, "/devices", "/settings", "/subscription", "/notifications", "/reports", "/integrations", "/api-keys", "/website", "/files", "/bookings", "/reviews", "/referrals", "/risk-center", "/audit", "/modules"]) {
          if ((width === 360 || width === 430) && !["/devices", "/settings", "/files"].includes(path)) continue;
          failures.length = 0; serverErrors.length = 0;
          await owner.goto(path);
          // Background polling is valid on authenticated pages, so networkidle
          // is only a bounded settling hint rather than a completion contract.
          await owner.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
          const state = await owner.evaluate(() => ({ text: document.body.innerText.slice(0, 8000), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            overflowElements: [...document.querySelectorAll("main *")].filter(node => node.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 12).map(node => ({ tag: node.tagName, class: node.className })) }));
          pages.push({ width, path, finalPath: new URL(owner.url()).pathname, ...state, errors: [...failures], serverErrors: [...serverErrors] });
          await owner.screenshot({ path: testInfo.outputPath(`owner-${width}-${path.replaceAll("/", "_")}.png`), fullPage: true });
          expect.soft(state.overflow, `${width} ${path}`).toBeLessThanOrEqual(1);
          expect.soft(failures, `${width} ${path}`).toEqual([]);
          expect.soft(serverErrors, `${width} ${path}`).toEqual([]);
        }
      }
      evidence.ownerPages = pages;
      stages.push("new owner route sweep on desktop and mobile");
    }
    expect(errors).toEqual([]);
    expect(outbound).toEqual([]);
    stages.push("independent database reconciliation");
    evidence.status = testInfo.errors.length ? "failed" : "passed";
  } finally {
    evidence.status ??= "failed";
    evidence.pageErrors = errors;
    evidence.blockedOutboundOrigins = outbound;
    writeFileSync(resolve(process.env.TAPPIX_LAUNCH_EVIDENCE!, "workflow.json"), JSON.stringify(evidence, null, 2));
    // The Playwright fixture owns these contexts and closes them after the
    // test. Closing them sequentially can hang when a navigation was aborted.
  }
});
