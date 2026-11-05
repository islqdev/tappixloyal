import { expect, test as base, type Page } from "@playwright/test";
import { cardAssets, fixtures } from "./fixtures";

const test = base.extend<{ visual: { seen: Set<string>; data: Record<string, unknown> } }>({
  visual: [async ({ page, context, baseURL, colorScheme }, use) => {
    const data = structuredClone(fixtures);
    const seen = new Set<string>();
    const unexpected: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    // A dummy cookie only passes the Next proxy; every API response is mocked.
    await context.addCookies([{ name: "tappix_access", value: "visual-fixture-only", url: baseURL! }]);
    await page.clock.setFixedTime(new Date("2026-08-31T12:00:00Z"));
    await page.addInitScript(theme => localStorage.setItem("tappix:theme", theme), colorScheme!);
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(baseURL!).origin) {
        unexpected.push(`External resource: ${url.origin}${url.pathname}`);
        await route.abort();
      } else if (url.pathname.startsWith("/api/")) {
        const path = url.pathname.replace(/^\/api\/v1/, "");
        if (request.method() !== "GET" || !Object.hasOwn(data, path)) {
          unexpected.push(`${request.method()} ${url.pathname}`);
          await route.fulfill({ status: 501, json: { success: false, error: { message: "Missing visual fixture" } } });
          return;
        }
        await route.fulfill({ json: { success: true, data: data[path] } });
        seen.add(path);
      } else {
        await route.continue();
      }
    });
    await use({ seen, data });
    expect(unexpected, "Add explicit fixtures; never fall through to a live API").toEqual([]);
    expect(seen.has("/session/context"), "Business screens must use the combined session bootstrap").toBe(true);
    expect(seen.has("/auth/me"), "Business shell must not restore the duplicate identity request").toBe(false);
    expect(seen.has("/workspaces"), "Business shell must not restore the duplicate workspace request").toBe(false);
    expect(errors, "The baseline must contain a working screen").toEqual([]);
  }, { auto: true }],
});

async function ready(page: Page, theme: string) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator(".product-shell")).toBeVisible();
  await expect(page.locator(".sidebar-meta")).toHaveText("API доступен и совместим");
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  // Next's route announcer is an empty alert outside the application shell.
  await expect(page.locator(".product-shell").getByRole("alert")).toHaveCount(0);
  await page.evaluate(async assets => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, image => {
      image.loading = "eager";
      return image.decode();
    }));
    if (document.querySelector(".mini-pass")) {
      await Promise.all(assets.map(async source => {
        const image = new Image();
        image.src = source;
        await image.decode();
      }));
    }
  }, Object.values(cardAssets));
  await page.mouse.move(0, 0);
}

const screens = [
  { name: "overview", path: "/", selector: ".apple-overview", requests: ["/dashboard", "/branches", "/subscription"] },
  { name: "customers", path: "/customers", selector: ".crm-pagination", requests: ["/customers", "/branches"] },
  { name: "scanner", path: "/scanner", selector: ".staff-lookup-screen", requests: ["/branches"] },
  { name: "loyalty", path: "/loyalty", selector: ".apple-metrics-grid", requests: ["/settings/company", "/settings/guest-portal", "/loyalty/rules", "/loyalty/inactive", "/reward-definitions", "/reward-rules", "/analytics/loyalty-performance"] },
];

for (const screen of screens) {
  test(`${screen.name} loaded`, async ({ page, visual, colorScheme }) => {
    await page.goto(screen.path);
    await expect.poll(() => screen.requests.every(path => visual.seen.has(path))).toBe(true);
    await expect(page.locator(screen.selector)).toBeVisible();
    await ready(page, colorScheme!);
    if (screen.name === "customers") {
      await expect(page.locator(".crm-pagination")).toContainText("Найдено: 2");
    }
    await expect(page).toHaveScreenshot(`${screen.name}.png`, { fullPage: true });
  });
}

test("customers empty", async ({ page, visual, colorScheme }) => {
  visual.data["/customers"] = { items: [], total: 0, pages: 1 };
  await page.goto("/customers");
  await expect(page.getByText("Клиентов пока нет", { exact: true })).toBeVisible();
  await ready(page, colorScheme!);
  await expect(page).toHaveScreenshot("customers-empty.png", { fullPage: true });
});

test("new customer dialog", async ({ page, colorScheme }) => {
  await page.goto("/customers");
  await expect(page.locator(".crm-pagination")).toContainText("Найдено: 2");
  await ready(page, colorScheme!);
  await page.getByRole("button", { name: "Новый клиент", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Новый клиент" })).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("customer-dialog.png", { fullPage: true });
});

test("loyalty preview", async ({ page, colorScheme, isMobile, visual }) => {
  await page.goto("/loyalty");
  await expect.poll(() => screens.find(screen => screen.name === "loyalty")!.requests.every(path => visual.seen.has(path))).toBe(true);
  const editor = page.getByTestId("program-editor");
  await expect(editor.getByRole("switch")).toBeEnabled();
  await expect(page.locator(".apple-metrics-grid")).toBeVisible();
  await ready(page, colorScheme!);
  await editor.getByRole("radio", { name: "Подарок за визиты", exact: true }).click();
  if (isMobile) {
    await editor.getByRole("tab", { name: "Предпросмотр" }).click();
    await expect(editor.getByRole("tabpanel", { name: "Предпросмотр" })).toBeVisible();
  } else {
    await editor.getByRole("button", { name: "Предпросмотр", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Глазами клиента" })).toBeVisible();
  }
  const card = page.locator(".mini-pass:visible").last();
  await expect(card).toHaveClass(/has-photo/);
  await expect(card).toHaveCSS("--pass-image", `url("${cardAssets.backgroundUrl}")`);
  await expect(card.locator("header img")).toHaveAttribute("src", cardAssets.logoUrl);
  await expect(card).toContainText("Демонстрационный подарок за посещения");
  await ready(page, colorScheme!);
  await expect(page).toHaveScreenshot("loyalty-preview.png", { fullPage: true });
});
