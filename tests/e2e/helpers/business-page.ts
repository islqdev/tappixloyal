import { expect, type Browser, type Page, type Request, type Response } from "@playwright/test";
import { loginAsOwner } from "./session";

export async function ownerStorageState(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL });
  try {
    await loginAsOwner(await context.newPage());
    return await context.storageState();
  } finally {
    await context.close();
  }
}

export async function openSettledPage(page: Page, route: string, shell = ".product-shell") {
  const pending = new Set<Request>();
  const failures: string[] = [];
  let lastActivity = Date.now();
  const started = (request: Request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) {
      pending.add(request);
      lastActivity = Date.now();
    }
  };
  const finished = (request: Request) => {
    if (pending.delete(request)) lastActivity = Date.now();
  };
  const response = (value: Response) => {
    if (pending.has(value.request()) && value.status() >= 500) failures.push(`${value.status()} ${new URL(value.url()).pathname}`);
  };
  page.on("request", started);
  page.on("requestfinished", finished);
  page.on("requestfailed", finished);
  page.on("response", response);
  try {
    await page.goto(route);
    if (route === "/integrations") {
      // This route is intentionally unavailable while POS integrations are off.
      await expect(page.getByRole("heading", { name: "404", exact: true })).toBeVisible();
    } else {
      await expect(page.locator(route === "/onboarding" ? ".guided-owner-launch" : shell)).toBeVisible();
    }
    // Next's speculative RSC streams need not become idle for the current page
    // to be ready. Still require its real API reads and loading UI to settle.
    await expect.poll(() => pending.size > 0
      ? [...pending].map(request => new URL(request.url()).pathname)
      : Date.now() - lastActivity < 500 ? ["API settling"] : [],
    { message: `${route}: API requests must settle`, timeout: 10_000 }).toEqual([]);
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    expect(failures, `${route}: API server errors`).toEqual([]);
    await expect(page).not.toHaveURL(/\/login(?:[?#]|$)/);
  } finally {
    page.off("request", started);
    page.off("requestfinished", finished);
    page.off("requestfailed", finished);
    page.off("response", response);
  }
}
