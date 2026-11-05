import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(`staff buttons keep their styling and behavior in ${theme}`, async ({ page }, testInfo) => {
    await page.context().addCookies([{ name: "tappix_access", value: "visual-test", url: testInfo.project.use.baseURL! }]);
    await page.addInitScript(value => localStorage.setItem("tappix:theme", value), theme);
    let releaseLookup: () => void = () => {};
    const lookupReady = new Promise<void>(resolve => { releaseLookup = resolve; });
    await page.route("**/api/v1/**", async route => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "");
      const fixtures: Record<string, unknown> = {
        "/session/context": { identity: { role: "company_owner", firstName: "Тест", lastName: "" }, workspaces: [] },
        "/auth/me": { role: "company_owner", firstName: "Тест", lastName: "" },
        "/workspaces": [],
        "/branches": [{ id: "1", name: "Главный", active: true }],
        "/system/compatibility": { contractVersion: 1 },
        "/staff/customers/lookup": { id: "test", firstName: "Тест", lastName: "", totalPoints: 100, totalVisits: 1, rewards: [], rewardProgress: [] },
      };
      if (path === "/staff/customers/lookup") await lookupReady;
      await route.fulfill({ json: { success: true, data: fixtures[path] ?? {} } });
    });
    await page.goto("/scanner");
    const find = page.getByRole("button", { name: "Найти", exact: true });
    await expect(find).toHaveCSS("border-radius", "8px");
    await expect(find).toHaveCSS("appearance", "none");
    expect(await find.evaluate(element => {
      const expected = document.createElement("span");
      expected.style.backgroundColor = "var(--accent)";
      element.append(expected);
      const color = getComputedStyle(expected).backgroundColor;
      expected.remove();
      return getComputedStyle(element).backgroundColor === color;
    })).toBe(true);
    expect((await find.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const input = page.getByRole("textbox", { name: "Код клиента или телефон" });
    await input.fill("123456");
    await find.click();
    await expect(find).toBeDisabled();
    await expect(find).toHaveText("Найти");
    releaseLookup();
    const next = page.getByRole("button", { name: "Следующий клиент" });
    await expect(next).toBeVisible();
    await expect(next).toHaveCSS("border-radius", "8px");
    await expect(next).toHaveCSS("appearance", "none");
    expect(await next.evaluate(element => {
      const expected = document.createElement("span");
      expected.style.backgroundColor = "var(--surface)";
      element.append(expected);
      const color = getComputedStyle(expected).backgroundColor;
      expected.remove();
      return getComputedStyle(element).backgroundColor === color;
    })).toBe(true);
    expect((await next.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await testInfo.attach(`staff-${theme}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    await next.click();
    await expect(input).toBeFocused();
    await expect(find).toBeEnabled();
  });
}
