import { randomInt } from "node:crypto";
import { expect, request, type Page } from "@playwright/test";

// Local development fixture seeded by migration 000006. Override through the
// environment when running against a non-local environment.
const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? "armat@tappix.kz";
const OWNER_PASSWORD = process.env.E2E_OWNER_PASSWORD ?? "Tappix2026!";

export async function registerCustomer(page: Page) {
  const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:8088";
  const owner = await request.newContext({ baseURL });
  let token: string;
  try {
    const login = await owner.post("/api/v1/auth/login", { data: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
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
  await page.getByRole("button", { name: "Получить карту", exact: true }).click();
  await expect(page).toHaveURL(/\/customer$/);
  await expect(page.getByRole("button", { name: /Показать карту на кассе/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /Показать карту на кассе/ })).toBeVisible();
}

export async function loginAsOwner(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER_EMAIL);
  await page.locator('input[name="password"]').fill(OWNER_PASSWORD);
  await page.getByRole("button", { name: /^(Войти|Продолжить|Войти в кабинет)$/ }).click();
  await expect(page).toHaveURL(/\/$/);
}
