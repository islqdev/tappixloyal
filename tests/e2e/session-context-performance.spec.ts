import { expect, test } from "@playwright/test";
import { loginAsOwner } from "./helpers/session";

test("business shell loads identity and workspaces in one request", async ({ page }) => {
  await loginAsOwner(page);
  const paths: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (["/api/v1/session/context", "/api/v1/auth/me", "/api/v1/workspaces"].includes(path)) {
      paths.push(path);
    }
  });

  const response = page.waitForResponse((item) => new URL(item.url()).pathname === "/api/v1/session/context");
  await page.goto("/customers");
  expect((await response).ok()).toBe(true);
  await expect(page.getByRole("heading", { name: "Клиенты" })).toBeVisible();

  expect(paths.filter((path) => path === "/api/v1/session/context")).toHaveLength(1);
  expect(paths.filter((path) => path === "/api/v1/auth/me")).toHaveLength(0);
  expect(paths.filter((path) => path === "/api/v1/workspaces")).toHaveLength(0);
});
