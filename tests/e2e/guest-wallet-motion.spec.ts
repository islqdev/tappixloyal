import { expect, test } from "@playwright/test";

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`guest visit updates and reward celebration (${reducedMotion})`, async ({ page, baseURL }, testInfo) => {
    expect(process.env.E2E_BASE_URL).toBeTruthy();
    if (!process.env.CI) expect(new URL(baseURL!).port).not.toBe("8088");
    await page.emulateMedia({ reducedMotion });
    let visits = 4;
    let target = 6;
    let fail = false;
    const writes: string[] = [];
    await page.route("**/api/v1/**", async route => {
      if (route.request().method() !== "GET") writes.push(route.request().url());
      if (fail) return route.fulfill({ status: 503, json: { success: false } });
      const path = new URL(route.request().url()).pathname.split("/").pop()!;
      const eligible = visits > 0 && visits % target === 0;
      const progress = eligible ? target : visits % target;
      const data: Record<string, unknown> = {
        me: { id: "motion-guest", firstName: "Мадина", company: "Кофейня Тёплый двор", companySlug: "motion-test", visits, points: 40, lastVisit: "2026-10-03T08:00:00Z", portal: { primaryColor: "#20765b" } },
        wallet: {
          customerCode: "123456", bonusValue: 40,
          loyalty: { mode: "stamps", progress, target, remaining: target - progress, eligible, rewardTitle: "Капучино в подарок" },
          level: { current: "Гость", next: "", remaining: 0, progress: 0, nextMin: 0 },
          nextReward: { title: "", target: 0, remaining: 0 },
        },
        history: [], rewards: [], cards: [],
      };
      await route.fulfill({ json: { success: true, data: data[path] } });
    });
    await page.goto("/customer");
    await expect(page.getByRole("img", { name: "4 из 6 посещений" })).toBeVisible();
    await page.getByRole("button", { name: "Показать QR", exact: true }).click();
    visits = 5;
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(page.getByRole("img", { name: "5 из 6 посещений" })).toBeVisible();
    await expect(page.getByText("Цель достигнута!")).toHaveCount(0);

    // Same visit is a milestone only after a five-visit program is confirmed by the API.
    target = 5;
    await page.getByRole("button", { name: "Показать QR", exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("img", { name: "5 из 5 посещений" })).toBeAttached();
    await expect(page.getByText("Цель достигнута!")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByText("Цель достигнута!")).toBeVisible();
    const confetti = page.getByTestId("guest-confetti");
    if (reducedMotion === "reduce") {
      await expect(confetti).toHaveCount(0);
      expect(await page.locator(".customer-screen").evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    } else {
      await expect(confetti.locator("i")).toHaveCount(54);
      const first = confetti.locator("i").first();
      const y = await first.evaluate(el => el.getBoundingClientRect().y);
      await expect.poll(() => first.evaluate(el => el.getBoundingClientRect().y)).toBeGreaterThan(y + 12);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.screenshot({ path: testInfo.outputPath(`reward-${reducedMotion}.png`) });
    await page.reload();
    await expect(page.getByRole("img", { name: "5 из 5 посещений" })).toBeVisible();
    await page.waitForTimeout(450);
    await expect(page.getByText("Цель достигнута!")).toHaveCount(0);

    await page.getByRole("button", { name: "Включить тёмную тему" }).click();
    fail = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText(/Не удалось обновить карту/)).toBeVisible();
    await expect(page.getByRole("img", { name: "5 из 5 посещений" })).toBeVisible();
    await expect(page.getByRole("main", { name: "Загрузка карты" })).toHaveCount(0);
    fail = false;
    visits = 10;
    await page.getByRole("button", { name: "Повторить", exact: true }).click();
    await expect(page.getByText(/Не удалось обновить карту/)).toHaveCount(0);
    await expect(page.getByText("Цель достигнута!")).toBeVisible();
    await expect.poll(() => page.getByRole("status").filter({ hasText: "Цель достигнута!" }).evaluate(el => getComputedStyle(el).opacity)).toBe("1");
    await page.screenshot({ path: testInfo.outputPath(`reward-dark-${reducedMotion}.png`) });
    expect(writes).toEqual([]);
  });
}
