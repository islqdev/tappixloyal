import { expect, test } from "@playwright/test";

test("product scene is readable and links to the real guest-card example", async ({ page }, testInfo) => {
  await page.goto("/welcome");
  const hero = page.getByRole("region", { name: "Tappix", exact: true });
  await expect(hero.locator('img[src*="cafe-"]')).toHaveCount(0);
  const scene = page.getByTestId("product-scene");
  const phone = page.getByTestId("hero-phone");
  const qr = scene.getByRole("button", { name: "Показать QR в примере" });
  await qr.click();
  await expect(scene.getByText("Рабочий код доступен в карте гостя.")).toBeVisible();
  await scene.getByRole("button", { name: "Закрыть пример QR" }).click();
  await expect(qr).toHaveAttribute("aria-expanded", "false");
  await expect(qr).toBeFocused();
  await qr.click();
  await page.keyboard.press("Escape");
  await expect(qr).toHaveAttribute("aria-expanded", "false");
  const device = await phone.evaluate(element => {
    const shell = element as HTMLElement;
    const screen = shell.firstElementChild as HTMLElement;
    const nav = screen.querySelector("nav")!;
    const content = nav.previousElementSibling!;
    return { ratio: shell.offsetWidth / shell.offsetHeight,
      overflow: screen.scrollHeight - screen.clientHeight,
      contentBottom: content.getBoundingClientRect().bottom,
      navTop: nav.getBoundingClientRect().top,
      transform: getComputedStyle(shell).transform };
  });
  expect(device.ratio).toBeCloseTo(390 / 804, 2);
  expect(device.overflow).toBeLessThanOrEqual(1);
  if (page.viewportSize()!.width <= 700) {
    expect(device.transform).toBe("none");
    expect(device.contentBottom).toBeLessThanOrEqual(device.navTop + 1);
  }
  await scene.evaluate(element => window.scrollTo({ top: element.getBoundingClientRect().top + window.scrollY - 80, behavior: "instant" }));
  await scene.screenshot({ path: testInfo.outputPath("iphone-scene.png") });
  await page.getByRole("region", { name: "Пример рабочего места сотрудника" }).screenshot({ path: testInfo.outputPath("cashier.png") });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(hero.getByRole("link", { name: "Попробовать без регистрации" })).toBeInViewport();
  await expect(scene).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("hero.png") });
  const guestLink = hero.getByRole("link", { name: "Посмотреть карту гостя" });
  if (await guestLink.isVisible()) {
    await guestLink.click();
    await expect(page).toHaveURL(/#product$/);
  }
  else {
    await page.locator('footer a[href="/welcome/guests"]').click();
    await expect(page).toHaveURL(/\/welcome\/guests$/);
    await page.getByRole("heading", { name: "«До подарка ещё два визита»" }).scrollIntoViewIfNeeded();
  }
  await expect(page.getByRole("heading", { name: "«До подарка ещё два визита»" })).toBeInViewport();
  const screen = page.getByRole("img", { name: /Экран карты Tappix/ });
  await screen.scrollIntoViewIfNeeded();
  await expect.poll(() => screen.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const geometry = await screen.evaluate(image => {
    const rect = image.getBoundingClientRect();
    const source = image as HTMLImageElement;
    return { ratio: rect.width / rect.height, sourceRatio: source.naturalWidth / source.naturalHeight,
      transforms: [image, image.parentElement, image.parentElement?.parentElement].map(element => getComputedStyle(element!).transform) };
  });
  expect(geometry.ratio).toBeCloseTo(geometry.sourceRatio, 2);
  expect(geometry.transforms).toEqual(["none", "none", "none"]);
  await screen.screenshot({ path: testInfo.outputPath("guest-card.png") });
  await page.getByRole("link", { name: "Открыть пример карты" }).click();
  await expect(page).toHaveURL(/\/demo$/);
});
