import { randomInt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, request, test, type APIResponse, type Page, type Response } from "@playwright/test";

// Local development fixture seeded by migration 000006. Override through the
// environment when running against a non-local environment.
const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? "armat@tappix.kz";
const OWNER_PASSWORD = process.env.E2E_OWNER_PASSWORD ?? "Tappix2026!";

// Real browser journeys share one IP. Respect the server budget without
// disabling it or retrying failures that may already have performed a write.
async function authRequest<T extends APIResponse | Response>(operation: () => Promise<T>): Promise<T> {
  const response = await operation();
  if (response.status() !== 429) return response;
  const seconds = Number(response.headers()["retry-after"]);
  expect(seconds, "Rate limit response must include a bounded Retry-After").toBeGreaterThan(0);
  expect(seconds).toBeLessThanOrEqual(60);
  test.setTimeout(test.info().timeout + (seconds + 1) * 1000);
  await sleep((seconds + 1) * 1000);
  return operation();
}
export async function registerCustomer(page: Page) {
  const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:8088";
  const owner = await request.newContext({ baseURL });
  let token: string;
  try {
    const login = await authRequest(() => owner.post("/api/v1/auth/login", { data: { email: OWNER_EMAIL, password: OWNER_PASSWORD } }));
    expect(login.ok()).toBe(true);
    const response = await owner.get("/api/v1/devices");
    expect(response.ok()).toBe(true);
    const devices = (await response.json()).data as { token: string; active: boolean; destination: string }[];
    const device = devices.find(item => item.active && item.destination === "join");
    expect(device, "Seeded business needs an active registration device").toBeTruthy();
    token = device!.token;
  } finally {
    await owner.dispose();
  }
  await page.goto(`/join/${token}`);
  await page.getByRole("button", { name: "Получить карту" }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.getByLabel("Имя", { exact: true }).fill("Клиент E2E");
  await page.getByLabel("Телефон", { exact: true }).fill(`+7700${randomInt(0, 10000000).toString().padStart(7, "0")}`);
  await page.getByRole("checkbox", { name: /Согласен/ }).check();
  await page.getByRole("checkbox", { name: /Принимаю условия/ }).check();
  const registration = await authRequest(async () => {
    const response = page.waitForResponse(response => response.url().endsWith("/api/v1/customer/register") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Получить карту", exact: true }).click();
    return response;
  });
  expect(registration.ok()).toBe(true);
  await expect(page).toHaveURL(/\/customer$/);
  await expect(page.getByRole("button", { name: "Показать QR", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Показать QR", exact: true })).toBeVisible();
}

export async function loginAsOwner(page: Page) {
  await loginWithCredentials(page, OWNER_EMAIL, OWNER_PASSWORD);
}

export async function loginWithCredentials(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.locator('input[name="password"]').fill(password);
  const login = await authRequest(async () => {
    const response = page.waitForResponse(response => response.url().endsWith("/api/v1/auth/login") && response.request().method() === "POST");
    await page.getByRole("button", { name: /^(Войти|Продолжить|Войти в кабинет)$/ }).click();
    return response;
  });
  expect(login.ok()).toBe(true);
  await expect(page).toHaveURL(/\/$/);
}
