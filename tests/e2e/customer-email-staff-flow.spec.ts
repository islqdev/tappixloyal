import { randomUUID } from "node:crypto";
import { expect, request, test } from "@playwright/test";
import { loginAsOwner, registerCustomer } from "./helpers/session";

test.use({ trace: "off", screenshot: "off", video: "off" });

test("verified email restores a card after a staff visit", async ({ page, browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The mobile registration and scanner journeys have separate coverage.");
  const email = `qa-${randomUUID()}@example.test`;
  const mailpit = await request.newContext({ baseURL: process.env.E2E_MAILPIT_URL ?? "http://localhost:8025" });
  const ownerContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL });

  async function readCode(subject: string) {
    const response = await mailpit.get("/api/v1/messages");
    if (!response.ok()) return "";
    const list = await response.json() as { messages?: { ID: string; Subject: string; To: { Address: string }[] }[] };
    const message = list.messages?.find(item => item.Subject === subject && item.To.some(to => to.Address === email));
    if (!message) return "";
    const detail = await mailpit.get(`/api/v1/message/${encodeURIComponent(message.ID)}`);
    if (!detail.ok()) return "";
    const body = await detail.json() as { Text?: string };
    return body.Text?.match(/Ваш код: (\d{6})/)?.[1] ?? "";
  }

  try {
    await registerCustomer(page);
    await page.getByRole("button", { name: "Показать QR", exact: true }).click();
    const code = (await page.getByRole("dialog", { name: "Покажите этот код сотруднику" }).getByText(/^\d{3} \d{3}$/).textContent())!.trim();
    await page.getByRole("button", { name: "Закрыть" }).click();
    await page.getByRole("button", { name: "Настройки карты" }).click();
    const access = page.getByRole("region", { name: "Доступ по email" });
    await access.getByLabel("Email").fill(email);
    await access.getByRole("button", { name: "Получить код на email" }).click();
    await expect(access.getByText(/Тестовая почта Mailpit/)).toBeVisible();
    let verificationCode = "";
    await expect.poll(async () => Boolean(verificationCode = await readCode("Подтверждение email карты Tappix"))).toBe(true);
    await access.getByLabel("Код из письма").fill(verificationCode);
    await access.getByRole("button", { name: "Подтвердить email" }).click();
    await expect(access.getByText(`Подтверждён: ${email}`)).toBeVisible();

    const owner = await ownerContext.newPage();
    await loginAsOwner(owner);
    await owner.goto("/scanner");
    await owner.getByLabel(/Код клиента или телефон/).fill(code);
    await owner.getByRole("button", { name: "Найти", exact: true }).click();
    await expect(owner.getByRole("heading", { name: "Клиент E2E" })).toBeVisible();
    await owner.getByRole("button", { name: /Добавить посещение/ }).click();
    await expect(owner.locator(".staff-success-state")).toContainText("Посещение добавлено");
    await owner.getByRole("button", { name: "Следующий клиент" }).click();
    await expect(owner.getByLabel(/Код клиента или телефон/)).toBeFocused();

    await page.context().clearCookies();
    await page.goto("/customer?company=dentline");
    await page.getByRole("button", { name: "Войти по подтверждённому email" }).click();
    const login = page.getByRole("region", { name: "Доступ по email" });
    await login.getByLabel("Email").fill(email);
    await login.getByRole("button", { name: "Получить код на email" }).click();
    let loginCode = "";
    await expect.poll(async () => Boolean(loginCode = await readCode("Вход в карту Tappix"))).toBe(true);
    await login.getByLabel("Код из письма").fill(loginCode);
    await login.getByRole("button", { name: "Открыть карту" }).click();
    await expect(page.getByRole("button", { name: "Показать QR", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Показать QR", exact: true })).toBeVisible();
  } finally {
    await ownerContext.close();
    await mailpit.dispose();
  }
});

test("email login explains a network failure", async ({ page }) => {
  await page.goto("/customer?company=dentline");
  await page.getByRole("button", { name: "Войти по подтверждённому email" }).click();
  const login = page.getByRole("region", { name: "Доступ по email" });
  await login.getByLabel("Email").fill("qa-network@example.test");
  await page.route("**/api/v1/customer/email/login/request", route => route.abort("failed"));
  await login.getByRole("button", { name: "Получить код на email" }).click();
  await expect(login.getByRole("status")).toHaveText("Нет связи с сервером. Повторите попытку.");
});
