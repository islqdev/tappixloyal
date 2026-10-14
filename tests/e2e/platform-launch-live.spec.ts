import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { devices, expect, test, type Page, type Response } from "@playwright/test";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.skip(process.env.TAPPIX_LAUNCH_LIVE !== "isolated", "Explicit private-stack opt-in is required.");

test("isolated live mobile registration, employee visit and reward match platform activity", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "This test creates its own mobile guest and desktop staff contexts.");
  test.setTimeout(process.env.TAPPIX_LAUNCH_AUDIT === "1" ? 240_000 : 120_000);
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
  const company = randomUUID(), branch = randomUUID(), employee = randomUUID(), platform = randomUUID();
  const definition = randomUUID(), token = randomBytes(24).toString("hex");
  const password = randomBytes(24).toString("hex");
  const tag = company.slice(0, 8), companyName = `TEST Launch ${tag}`;
  const staffEmail = `staff-${tag}@example.test`, platformEmail = `platform-${tag}@example.test`;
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
      ('${employee}','${company}','${branch}','TEST Employee','${staffEmail}',crypt('${password}',gen_salt('bf',10)),'employee');
    INSERT INTO company_memberships(company_id,user_id,role,status) VALUES('${company}','${employee}','staff','active');
    INSERT INTO users(id,first_name,email,password_hash,role,mfa_secret,mfa_enabled,mfa_enabled_at) VALUES
      ('${platform}','TEST Platform','${platformEmail}',crypt('${password}',gen_salt('bf',10)),'super_admin','${mfaSecret}',true,now());
    INSERT INTO subscriptions(company_id,plan_code,status,current_period_ends_at) VALUES('${company}','start','active',now()+interval '30 days');
    INSERT INTO company_modules(company_id,module_code,enabled) SELECT '${company}',code,true FROM modules WHERE code IN ('core','crm','loyalty','analytics');
    INSERT INTO devices(company_id,branch_id,kind,name,token) VALUES('${company}','${branch}','qr','TEST Join','${token}');
    INSERT INTO company_settings(company_id,branding) VALUES('${company}','{"guestPortal":{"loyaltyMode":"points","welcomeTitle":"TEST Launch","primaryColor":"#2563EB"}}');
    INSERT INTO loyalty_rules(company_id,name,event_type,actions) VALUES('${company}','TEST Visit Points','visit_created','{"amount":20}');
    INSERT INTO reward_definitions(id,company_id,name,reward_type,repeatable) VALUES('${definition}','${company}','TEST First Visit','gift',false);
    INSERT INTO reward_rules(company_id,definition_id,event_type,threshold,progress_mode) VALUES('${company}','${definition}','visit_created',1,'lifetime');
    COMMIT;`);

  const guestContext = await browser.newContext({ ...devices["Pixel 5"], viewport: { width: 390, height: 844 }, baseURL: origin, locale: "ru-RU", serviceWorkers: "block" });
  const staffContext = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, locale: "ru-RU", serviceWorkers: "block" });
  const adminContext = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, locale: "ru-RU", serviceWorkers: "block" });
  const errors: string[] = [], outbound: string[] = [], stages: string[] = [];
  const evidence: Record<string, unknown> = { run, companyId: company, companyName, stages };
  const contexts = [guestContext, staffContext, adminContext];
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
  async function login(page: Page, email: string, platformLogin = false) {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.locator('input[name="password"]').fill(password);
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    if (platformLogin) {
      await page.getByLabel("Код подтверждения", { exact: true }).fill(totp());
      await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    }
    await expect(page).toHaveURL(platformLogin ? /\/admin$/ : /\/scanner$/);
  }
  async function noOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  try {
    const guest = await guestContext.newPage(), staff = await staffContext.newPage(), admin = await adminContext.newPage();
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
    const visitResponse = response(staff, "/visits", "POST");
    await staff.getByRole("button", { name: /Добавить посещение/ }).click();
    const visit = await data(await visitResponse);
    expect(visit.totalVisits).toBe(1);
    expect(visit.pointsAdded).toBe(20);
    await expect(staff.locator(".staff-success-state")).toBeVisible();
    await staff.screenshot({ path: testInfo.outputPath("employee-visit.png"), fullPage: true });
    stages.push("employee scanner code lookup and valid visit");
    await staff.getByRole("button", { name: "Следующий клиент", exact: true }).click();
    const afterVisit = await lookup();
    expect(afterVisit.totalVisits).toBe(1);
    expect(afterVisit.totalPoints).toBe(20);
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
    expect(me.visits).toBe(1);
    expect(me.points).toBe(20);

    await login(admin, platformEmail, true);
    await expect(admin.getByRole("heading", { name: "Обзор", exact: true })).toBeVisible();
    const activityResponse = admin.waitForResponse(r => {
      const url = new URL(r.url());
      return url.pathname === "/api/v1/admin/activity" && url.searchParams.get("companyId") === company;
    });
    await admin.getByRole("combobox", { name: "Компания", exact: true }).selectOption(company);
    const activity = await data(await activityResponse);
    const expected = { companies: 1, guests: 1, staff: 1, visits: 1, visitors: 1, registrations: 1, returning: 0, rewards: 1 };
    expect(activity.metrics).toEqual(expected);
    expect(activity.companies).toHaveLength(1);
    expect(activity.companies[0]).toMatchObject({ id: company, guests: 1, staff: 1, visits: 1, visitors: 1, registrations: 1, returning: 0, rewards: 1 });
    expect(activity.series.reduce((sum: number, day: { visits: number }) => sum + day.visits, 0)).toBe(1);
    expect(activity.timezone).toBe("Asia/Almaty");
    for (const label of ["Посещения", "Гостей пришло", "Новые гости", "Награды выданы"]) {
      await expect(admin.getByRole("article").filter({ has: admin.getByText(label, { exact: true }) }).locator("strong")).toHaveText("1");
    }
    await noOverflow(admin);
    await admin.screenshot({ path: testInfo.outputPath("platform-activity.png"), fullPage: true });
    evidence.metrics = activity.metrics;
    stages.push("platform MFA login and company-scoped activity UI/API counts");

    for (const [kind, name] of [["guests", "Гости"], ["staff", "Сотрудники"], ["visits", "Посещения"]]) {
      const pending = admin.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname === "/api/v1/admin/directory" && url.searchParams.get("kind") === kind && url.searchParams.get("companyId") === company;
      });
      await admin.getByRole("navigation", { name: "Данные платформы" }).getByRole("button", { name, exact: true }).click();
      const directory = await data(await pending);
      expect(directory.total).toBe(1);
      expect(directory.items).toHaveLength(1);
      expect(directory.items[0].companyId).toBe(company);
      if (kind === "guests") expect(directory.items[0]).toMatchObject({ id: customer, visits: 1, points: 20 });
      if (kind === "staff") expect(directory.items[0]).toMatchObject({ email: staffEmail, role: "staff", status: "active" });
      if (kind === "visits") expect(directory.items[0]).toMatchObject({ id: visit.id, customerId: customer, points: 20, branch: "TEST Counter" });
      await expect(admin.getByRole("table").locator("tbody tr")).toHaveCount(1);
      await expect(admin.getByRole("table")).toContainText(kind === "staff" ? "TEST Employee" : "TEST Guest");
    }
    stages.push("platform guest, employee and visit directory rows");
    const persisted = JSON.parse(sql(`SELECT json_build_object(
      'guests',(SELECT count(*) FROM customers WHERE company_id='${company}'),
      'visits',(SELECT count(*) FROM visits WHERE company_id='${company}' AND reversed_at IS NULL),
      'employeeVisits',(SELECT count(*) FROM visits WHERE company_id='${company}' AND employee_id='${employee}'),
      'rewards',(SELECT count(*) FROM customer_rewards WHERE company_id='${company}' AND status='redeemed' AND redeemed_by='${employee}'),
      'points',(SELECT total_points FROM customers WHERE company_id='${company}' AND id='${customer}'));`));
    expect(persisted).toEqual({ guests: 1, visits: 1, employeeVisits: 1, rewards: 1, points: 20 });
    evidence.persisted = persisted;
    if (process.env.TAPPIX_LAUNCH_AUDIT === "1") {
      evidence.registrationEvent = JSON.parse(sql(`SELECT properties FROM customer_events WHERE company_id='${company}' AND customer_id='${customer}' AND event_type='customer.registered' LIMIT 1`));
      expect(evidence.registrationEvent).toMatchObject({ legalVersion: "2026-09-14-draft-1", consent: true, termsAccepted: true, purpose: "loyalty_membership" });
      expect(Number.isNaN(Date.parse((evidence.registrationEvent as { acceptedAt: string }).acceptedAt))).toBe(false);
      const ownerID = randomUUID(), ownerEmail = `owner-${tag}@example.test`;
      sql(`BEGIN;
        INSERT INTO users(id,company_id,first_name,email,password_hash,role) VALUES
          ('${ownerID}','${company}','TEST Owner','${ownerEmail}',crypt('${password}',gen_salt('bf',10)),'company_owner');
        INSERT INTO company_memberships(company_id,user_id,role,status) VALUES('${company}','${ownerID}','owner','active');
        COMMIT;`);
      const ownerContext = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, locale: "ru-RU", serviceWorkers: "block" });
      contexts.push(ownerContext);
      await ownerContext.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const owner = await ownerContext.newPage();
      await owner.goto("/login");
      await owner.getByLabel("Email", { exact: true }).fill(ownerEmail);
      await owner.getByLabel("Пароль", { exact: true }).fill(password);
      await owner.getByRole("button", { name: "Продолжить", exact: true }).click();
      await expect(owner).toHaveURL(/\/$/);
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
          await owner.waitForLoadState("networkidle");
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
    for (const context of contexts) await context.close();
  }
});
