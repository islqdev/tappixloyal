import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixtures as sharedFixtures } from "../visual/fixtures";

// Run with an explicit E2E_BASE_URL and desktop/mobile-320/mobile-375 projects.
// All API traffic is synthetic; opening/dismissing must never submit a mutation.
const fixtures: Record<string, unknown> = {
  ...sharedFixtures,
  "/reports/schedules": [{ id: "dialog-report", name: "Тестовый отчёт", channel: "email", recipients: ["test@example.invalid"], frequency: "weekly", timezone: "Asia/Almaty", sendHour: 9, format: "pdf", active: true }],
  "/reports/runs": [],
  "/company/audit": [],
  "/operation-approvals": [{ id: "dialog-approval", operation: "bonus.credit", amount: 5000, reason: "Проверка начисления", status: "pending", requestedAt: "2026-09-30T08:00:00Z", expiresAt: "2026-10-01T08:00:00Z", customerId: "dialog-customer", customer: "Тестовый клиент", branch: "Тестовый филиал", requester: "Тестовый сотрудник" }],
  "/risk-investigations": { items: [{ id: "dialog-risk", operation: "bonus.credit", ruleCode: "large_manual_adjustment", severity: "blocked", status: "open", reason: "Проверка крупного начисления", createdAt: "2026-09-30T08:00:00Z", customer: "Тестовый клиент", phone: "", branch: "Тестовый филиал", actor: "Тестовый сотрудник", resolution: "", metadata: {} }], summary: { open: 1, blocked: 1, reviewed30Days: 0 } },
  "/referrals/program": null,
  "/referrals/analytics": { clicks: 0, registrations: 0, qualified: 0, rewarded: 0, revenue: 0, rewardCost: 0, conversionRate: 0, qualificationRate: 0, leaders: [] },
  "/customer/me": { id: "dialog-customer", firstName: "Тестовый", lastName: "Клиент", phone: "+70000000000", points: 100, visits: 2, level: "basic", company: "Тестовая студия", companySlug: "dialog-studio", logoUrl: "", portal: { loyaltyMode: "points" } },
  "/customer/wallet": { customerCode: "123456", level: { current: "basic", next: "silver", progress: 20, remaining: 8, nextMin: 10 }, loyalty: { mode: "points", eligible: false, progress: 20, remaining: 400, target: 500, rewardTitle: "Подарок", balancePoints: 100, balanceValue: 100 }, bonusValue: 100, bonusExpiry: { amount: 0 }, nextReward: { title: "Подарок", remaining: 400, target: 500 }, referralCode: "DIALOG", referralUrl: "" },
  "/customer/history": [],
  "/customer/rewards": [],
  "/customer/telegram": { configured: false, linked: false, subscribed: false },
  "/customer/email": { email: "", verified: false },
};

type Scenario = {
  name: string;
  path: string;
  selector: string;
  trigger: string;
  prepare?: (page: Page) => Promise<void>;
};

const scenarios: Scenario[] = [
  { name: "new customer", path: "/customers", selector: '.customer-dialog-frame', trigger: "Новый клиент" },
  { name: "shared confirmation", path: "/reports", selector: ".confirm-dialog", trigger: "Удалить Тестовый отчёт" },
  { name: "program preview", path: "/loyalty", selector: ".program-preview-dialog", trigger: "Предпросмотр", prepare: async page => {
    await expect(page.getByTestId("program-editor").getByRole("switch")).toBeEnabled();
  } },
  { name: "program publish", path: "/loyalty", selector: ".program-publish-dialog", trigger: "Опубликовать", prepare: async page => {
    const toggle = page.getByTestId("program-editor").getByRole("switch");
    await expect(toggle).toBeEnabled();
    await toggle.click();
  } },
  { name: "section search", path: "/customers", selector: ".command-panel", trigger: "Найти раздел" },
  { name: "report schedule", path: "/reports", selector: ".report-dialog-frame", trigger: "Создать расписание" },
  { name: "audit approve", path: "/audit", selector: ".approval-dialog-frame", trigger: "Одобрить" },
  { name: "audit reject", path: "/audit", selector: ".approval-dialog-frame", trigger: "Отклонить" },
  { name: "risk decision", path: "/risk-center", selector: ".risk-dialog-frame", trigger: "Рассмотреть" },
  { name: "referral example", path: "/referrals", selector: '.referral-example-bg [role="dialog"]', trigger: "Посмотреть пример" },
  { name: "wallet passive code", path: "/customer", selector: '.cashier-card[role="dialog"]', trigger: "Показать QR" },
];

async function assertContrast(button: Locator) {
  const ratio = await button.evaluate(element => {
    const parse = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const foreground = parse(getComputedStyle(element).color);
    let background = [255, 255, 255, 1];
    const layers: number[][] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      layers.unshift(parse(getComputedStyle(node).backgroundColor));
    }
    for (const layer of layers) {
      const alpha = layer[3] ?? 1;
      background = background.map((value, index) => index < 3 ? layer[index] * alpha + value * (1 - alpha) : 1);
    }
    const luminance = (color: number[]) => color.slice(0, 3).reduce((sum, value, index) => {
      const channel = value / 255;
      return sum + (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][index];
    }, 0);
    const alpha = foreground[3] ?? 1;
    const blended = foreground.map((value, index) => value * alpha + background[index] * (1 - alpha));
    const [low, high] = [luminance(blended), luminance(background)].sort((a, b) => a - b);
    return { ratio: (high + 0.05) / (low + 0.05), foreground, background };
  });
  expect.soft(ratio.ratio, `Cancel contrast: ${JSON.stringify(ratio)}`).toBeGreaterThanOrEqual(4.5);
}

for (const theme of ["light", "dark"] as const) {
  for (const scenario of scenarios) {
    test(`${scenario.name}: ${theme} dialog accessibility`, async ({ page, baseURL }, testInfo) => {
      const target = process.env.E2E_BASE_URL;
      expect(target, "Set E2E_BASE_URL explicitly to the coordinated QA server").toBeTruthy();
      if (!process.env.CI) {
        expect(new URL(target!).port, "Never use local production 8088").not.toBe("8088");
      }
      expect(baseURL).toBe(target);
      const writes: string[] = [];
      const unexpected: string[] = [];
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.context().addCookies([{ name: "tappix_access", value: "dialog-fixture", url: target! }]);
      await page.addInitScript(saved => {
        localStorage.setItem("tappix:theme", saved);
        document.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.theme = saved; }, { once: true });
      }, theme);
      await page.emulateMedia({ colorScheme: theme });
      await page.route("**/api/**", async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "");
        if (!["GET", "HEAD"].includes(request.method())) {
          writes.push(`${request.method()} ${path}`);
          await route.fulfill({ status: 405, json: { success: false, error: { message: "Dialog audit never submits" } } });
        } else if (Object.hasOwn(fixtures, path)) {
          await route.fulfill({ json: { success: true, data: fixtures[path] } });
        } else {
          unexpected.push(path);
          await route.fulfill({ status: 503, json: { success: false, error: { message: `Missing dialog fixture: ${path}` } } });
        }
      });
      const viewport = page.viewportSize()!;
      // Mobile exposes an inline preview tab, not a modal trigger. Cover the
      // reachable open-modal resize path and its responsive focus fallback.
      const resizePreview = scenario.name === "program preview" && viewport.width <= 760;
      if (resizePreview) await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(scenario.path);
      await scenario.prepare?.(page);
      const trigger = page.getByRole("button", { name: scenario.trigger, exact: true });
      await trigger.click();
      const dialog = page.locator(scenario.selector);
      await expect(dialog).toBeVisible();
      if (resizePreview) {
        await page.setViewportSize(viewport);
        testInfo.annotations.push({ type: "coverage", description: "Mobile preview modal opened on desktop then resized; direct mobile preview is inline." });
      }
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      await expect(dialog).toHaveAccessibleName(/\S/);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect.poll(() => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
      await page.evaluate(() => document.fonts.ready);
      // Measure the settled dialog, not the intermediate slide-in position.
      await dialog.evaluate(async element => {
        await Promise.all(element.getAnimations().map(animation => animation.finished));
      });

      const layout = await dialog.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          overflow: element.scrollWidth - element.clientWidth, width: innerWidth, height: innerHeight };
      });
      expect.soft(layout.left).toBeGreaterThanOrEqual(0);
      expect.soft(layout.right).toBeLessThanOrEqual(layout.width + 1);
      expect.soft(layout.top).toBeGreaterThanOrEqual(0);
      expect.soft(layout.bottom).toBeLessThanOrEqual(layout.height + 1);
      expect.soft(layout.overflow, "Dialog content must fit horizontally").toBeLessThanOrEqual(1);

      const axe = await new AxeBuilder({ page }).include(scenario.selector)
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "best-practice"]).analyze();
      expect.soft(axe.violations, JSON.stringify(axe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })))).toEqual([]);
      const cancel = dialog.getByRole("button", { name: "Отмена", exact: true });
      if (await cancel.count()) {
        await cancel.scrollIntoViewIfNeeded();
        await assertContrast(cancel);
        await cancel.hover();
        await assertContrast(cancel);
      }
      await testInfo.attach(`${scenario.name}-${theme}`, { body: await dialog.screenshot(), contentType: "image/png" });

      const controls = dialog.locator('a[href]:visible, button:enabled:visible, input:enabled:visible, select:enabled:visible, textarea:enabled:visible, [tabindex="0"]:visible');
      await controls.first().focus();
      await page.keyboard.press("Shift+Tab");
      await expect.soft(controls.last()).toBeFocused();
      await page.keyboard.press("Tab");
      await expect.soft(controls.first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect.soft(resizePreview ? page.getByRole("tab", { name: "Настройка", exact: true }) : trigger).toBeFocused();
      expect(writes, "Opening and dismissing dialogs must not write").toEqual([]);
      expect(unexpected, "Every API read needs an explicit synthetic fixture").toEqual([]);
      expect(errors, "Dialog runtime errors").toEqual([]);
    });
  }
}
