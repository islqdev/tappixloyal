import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6ZAAAAABJRU5ErkJggg==", "base64");

async function fixture(page: Page, theme: string) {
  const published: Record<string, unknown>[] = [];
  const uploads: string[] = [];
  await page.context().addCookies([{ name: "tappix_csrf", value: "loyalty-editor-fixture", url: test.info().project.use.baseURL as string || "http://localhost:8088" }]);
  await page.addInitScript(value => localStorage.setItem("tappix:theme", value), theme);
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data: unknown;
    switch (path) {
      case "/api/v1/session/context": data = { identity: { role: "company_owner", firstName: "Армат", lastName: "" }, workspaces: [{ id: "fixture", name: "Tappix Studio", current: true, role: "company_owner", plan: "pro" }] }; break;
      case "/api/v1/auth/me": data = { role: "company_owner", firstName: "Армат", lastName: "" }; break;
      case "/api/v1/workspaces": data = [{ id: "fixture", name: "Tappix Studio", current: true, role: "company_owner", plan: "pro" }]; break;
      case "/api/v1/system/compatibility": data = { contractVersion: 1 }; break;
      case "/api/v1/settings/company": data = { name: "Tappix Studio" }; break;
      case "/api/v1/settings/guest-portal":
        if (request.method() === "PATCH") published.push(request.postDataJSON());
        data = { loyaltyMode: "points", cashbackPercent: 5, pointsLifetimeDays: 30 };
        break;
      case "/api/v1/loyalty/rules": data = { welcomeBonus: 0, pointsPerVisit: 20, birthdayBonus: 0, visitsForReward: 10, rewardName: "Подарок" }; break;
      case "/api/v1/loyalty/inactive": data = { items: [] }; break;
      case "/api/v1/analytics/loyalty-performance": data = { hasData: false, days: 30 }; break;
      case "/api/v1/reward-definitions":
      case "/api/v1/reward-rules": data = []; break;
      case "/api/v1/upload":
        uploads.push(request.postData() || "");
        data = { url: `/api/v1/public/files/editor-${uploads.length}.png` };
        break;
      default:
        if (path.startsWith("/api/v1/public/files/editor-")) {
          await route.fulfill({ contentType: "image/png", body: image });
        } else {
          await route.fulfill({ status: 503, json: { success: false, error: { message: `Unexpected fixture request: ${path}` } } });
        }
        return;
    }
    await route.fulfill({ json: { success: true, data } });
  });
  return { published, uploads };
}

test("loyalty header text clears every control without clipping or shrinking touch targets", async ({ page }) => {
  await fixture(page, "light");
  await page.goto("/loyalty");
  await expect(page.getByTestId("program-editor").getByRole("switch")).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  const bounds = await page.locator(".loyalty-page-v11 > .ui-page-header").evaluate(header => {
    const title = header.querySelector("h1")!;
    const heading = header.querySelector(".ui-page-heading")!.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(title);
    const text = Array.from(range.getClientRects());
    const controls = Array.from(header.querySelectorAll("button")).map(button => ({
      name: button.getAttribute("aria-label"), rect: button.getBoundingClientRect(),
    })).filter(({ rect }) => rect.width > 0 && rect.height > 0);
    return {
      overlaps: text.flatMap(rect => controls.filter(({ rect: control }) => rect.left < control.right && rect.right > control.left && rect.top < control.bottom && rect.bottom > control.top).map(({ name }) => name)),
      clippedText: text.filter(rect => rect.left < heading.left - 1 || rect.right > heading.right + 1 || rect.top < heading.top - 1 || rect.bottom > heading.bottom + 1).length,
      smallTargets: controls.filter(({ rect }) => rect.width < 44 || rect.height < 44).map(({ name }) => name),
      separateRow: heading.top >= Math.max(...controls.map(({ rect }) => rect.bottom)),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(bounds.overlaps).toEqual([]);
  expect(bounds.clippedText).toBe(0);
  expect(bounds.smallTargets).toEqual([]);
  expect(bounds.overflow).toBeLessThanOrEqual(1);
  if ((page.viewportSize()?.width ?? 1440) <= 380) expect(bounds.separateRow).toBe(true);
});

test("dialog focus returns to mounted editor controls after open-dialog resize", async ({ page }) => {
  await fixture(page, "light");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/loyalty");
  const editor = page.getByTestId("program-editor");
  await expect(editor.getByRole("switch")).toBeEnabled();
  await editor.getByRole("button", { name: "Предпросмотр" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Закрыть" })).toBeFocused();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(dialog.getByRole("button", { name: "Закрыть" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor.getByRole("tab", { name: "Настройка" })).toBeFocused();

  for (const initiallyMobile of [true, false]) {
    await page.setViewportSize({ width: initiallyMobile ? 375 : 1440, height: 1000 });
    await editor.getByRole("switch").click();
    if (initiallyMobile) await editor.getByRole("tab", { name: "Предпросмотр" }).click();
    const publish = editor.getByRole("button", { name: "Опубликовать" });
    await publish.click();
    await expect(dialog.getByRole("button", { name: "Закрыть" })).toBeFocused();
    await page.setViewportSize({ width: initiallyMobile ? 1440 : 375, height: 1000 });
    await expect(dialog.getByRole("button", { name: "Закрыть" })).toBeFocused();
    await dialog.getByRole("button", { name: "Вернуться к настройке" }).click();
    await expect(publish).toBeFocused();
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Запустить программу" }).click();
    await expect(dialog).toBeHidden();
    await expect(publish).toBeDisabled();
    await expect(initiallyMobile ? editor.getByRole("button", { name: "Предпросмотр" }) : editor.getByRole("tab", { selected: true })).toBeFocused();
  }
});

for (const theme of ["light", "dark"]) {
  test(`loyalty editor preserves mobile drafts, branding and publication in ${theme} theme`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const { published, uploads } = await fixture(page, theme);
    await page.goto("/loyalty");
    const editor = page.getByTestId("program-editor");
    const mobile = (page.viewportSize()?.width ?? 1440) <= 760;
    const settings = editor.getByRole("tab", { name: "Настройка" });
    const preview = editor.getByRole("tab", { name: "Предпросмотр" });
    await expect(editor.getByRole("switch")).toBeEnabled();
    if (mobile) {
      await expect(settings).toHaveAttribute("aria-selected", "true");
      await expect(editor.locator(".phone-preview")).toBeHidden();
      await expect(editor.getByLabel("Срок жизни баллов в днях")).toBeHidden();
      await editor.getByRole("button", { name: "Дополнительные настройки бонусов" }).click();
    } else {
      await expect(editor.getByRole("tablist")).toHaveCount(0);
      await expect(editor.locator(".phone-preview")).toBeVisible();
    }
    await editor.getByLabel("Срок жизни баллов в днях").fill("90");
    await editor.getByRole("radio", { name: "Растущая скидка", exact: true }).click();
    await editor.getByLabel("Начальная скидка в процентах").fill("20");
    await expect(editor.getByRole("alert")).toContainText("Максимальная скидка не может быть меньше начальной");
    await expect(editor.getByRole("button", { name: "Опубликовать" })).toBeDisabled();
    if (mobile) {
      await settings.focus();
      await page.keyboard.press("ArrowRight");
      await expect(preview).toBeFocused();
      await expect(editor.getByRole("alert")).toBeVisible();
      await page.keyboard.press("ArrowLeft");
      await expect(settings).toBeFocused();
    }
    await editor.getByLabel("Начальная скидка в процентах").fill("6");
    if (mobile) {
      await expect(editor.getByLabel("Прибавка к скидке в процентах")).toBeHidden();
      await editor.getByRole("button", { name: "Дополнительные настройки скидки" }).click();
    }
    await editor.getByLabel("Прибавка к скидке в процентах").fill("3");
    await editor.getByRole("radio", { name: "Подарок за визиты", exact: true }).click();
    await editor.getByLabel("Название награды").fill("Чай в подарок");
    await editor.getByLabel(/Логотип карты/).setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: image });
    await expect(editor.getByLabel(/Фото на карту/)).toBeEnabled();
    await editor.getByLabel(/Фото на карту/).setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: image });
    await expect(editor.getByRole("button", { name: "Опубликовать" })).toBeEnabled();
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).toContain("logo");
    expect(uploads[1]).toContain("asset");
    if (mobile) await editor.getByRole("button", { name: "Дополнительные настройки оформления" }).click();
    await editor.getByLabel("Основной цвет", { exact: true }).fill("#123456");
    await editor.getByLabel("Дополнительный цвет", { exact: true }).fill("#654321");
    await editor.getByRole("radio", { name: "Однотонный", exact: true }).check();

    const assertLayout = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      expect(await editor.evaluate(root => Array.from(root.querySelectorAll("button, input, fieldset")).filter(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 2).map(element => element.getAttribute("aria-label") || element.textContent))).toEqual([]);
    };
    await assertLayout();
    await testInfo.attach(`editor-settings-${theme}`, { body: await editor.screenshot({ path: testInfo.outputPath(`editor-settings-${theme}.png`) }), contentType: "image/png" });
    if (mobile) {
      const audit = await new AxeBuilder({ page }).include('[data-testid="program-editor"] [role="tablist"]').analyze();
      expect(audit.violations).toEqual([]);
      await settings.focus();
      await page.keyboard.press("End");
      await expect(preview).toBeFocused();
      await expect(preview).toHaveAttribute("aria-selected", "true");
      await expect(editor.getByRole("radiogroup")).toBeHidden();
      await expect(editor.getByRole("tabpanel", { name: "Предпросмотр" })).toContainText("Чай в подарок");
    }
    for (const mode of ["Бонусная система", "Растущая скидка", "Подарок за визиты"]) {
      if (mobile) {
        await preview.focus();
        await page.keyboard.press("Home");
      }
      await editor.getByRole("radio", { name: mode, exact: true }).click();
      if (mobile) {
        await settings.focus();
        await page.keyboard.press("End");
      }
      await expect(editor.locator(".mini-pass.has-photo.card-style-solid")).toBeVisible();
      await expect(editor.locator(".mini-pass")).toHaveCSS("--pass-accent", "#123456");
      await expect(editor.locator(".mini-pass")).toHaveCSS("--pass-secondary", "#654321");
      await expect(editor.locator(".mini-pass")).toHaveCSS("--pass-image", 'url("/api/v1/public/files/editor-2.png")');
    }
    await expect(editor.locator(".mini-pass.has-photo.card-style-solid")).toBeVisible();
    await expect(editor.locator(".mini-pass header img")).toHaveJSProperty("naturalWidth", 1);
    await assertLayout();
    await testInfo.attach(`editor-preview-${theme}`, { body: await editor.screenshot({ path: testInfo.outputPath(`editor-preview-${theme}.png`) }), contentType: "image/png" });
    expect(published).toHaveLength(0);
    await editor.getByRole("button", { name: "Опубликовать" }).click();
    await expect(page.getByRole("dialog")).toContainText("Чай в подарок");
    await page.getByRole("button", { name: "Запустить программу", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    expect(published).toEqual([expect.objectContaining({
      loyaltyMode: "stamps", stampReward: "Чай в подарок", pointsLifetimeDays: 90,
      discountStart: 6, discountStep: 3, cardStyle: "solid",
      primaryColor: "#123456", secondaryColor: "#654321",
      logoUrl: "/api/v1/public/files/editor-1.png", backgroundUrl: "/api/v1/public/files/editor-2.png",
    })]);
    if (mobile) {
      await preview.focus();
      await page.keyboard.press("Home");
      await expect(settings).toBeFocused();
      await expect(editor.getByLabel("Название награды")).toHaveValue("Чай в подарок");
      await preview.click();
      await page.setViewportSize({ width: 1440, height: 1000 });
      await expect(editor.getByRole("tablist")).toHaveCount(0);
      await expect(editor.getByLabel("Название награды")).toBeVisible();
    }
    const fields = await editor.locator(".apple-card-design-fields").boundingBox();
    const card = await editor.locator(".apple-card-design-preview").boundingBox();
    expect(card!.x).toBeGreaterThanOrEqual(fields!.x + fields!.width);
    await editor.getByRole("button", { name: "Предпросмотр" }).click();
    await expect(page.getByRole("dialog", { name: "Глазами клиента" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await editor.getByRole("radio", { name: "Бонусная система", exact: true }).click();
    await editor.getByLabel("Срок жизни баллов в днях").focus();
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(mobile ? preview : settings).toBeFocused();
    await page.keyboard.press("Home");
    await page.keyboard.press("Tab");
    await expect(editor.getByRole("tabpanel", { name: "Настройка" })).toBeFocused();
    expect(errors).toEqual([]);
  });
}
