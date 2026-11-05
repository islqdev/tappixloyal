import { expect, test } from "@playwright/test";
import { loginAsOwner } from "./helpers/session";

test("customer search sends one request after rapid typing", async ({ page }) => {
  await loginAsOwner(page);
  let searchRequests = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/customers" && url.searchParams.get("search")) {
      searchRequests++;
    }
  });

  await page.goto("/customers");
  const input = page.getByPlaceholder("Имя или телефон");
  await expect(input).toBeVisible();
  const finalResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/customers" && url.searchParams.get("search") === "Клиент";
  });
  await input.pressSequentially("Клиент", { delay: 20 });
  expect((await finalResponse).ok()).toBe(true);
  expect(searchRequests).toBe(1);
});
