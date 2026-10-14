import { expect, test } from "@playwright/test";

test("phone motion is controllable, responsive and reduced-motion safe", async ({ page }, testInfo) => {
  await page.goto("/welcome");
  const scene = page.getByTestId("product-scene");
  const phone = page.getByTestId("hero-phone");
  await scene.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  const animationState = () => phone.evaluate(element => getComputedStyle(element).animationPlayState);
  const mobile = page.viewportSize()!.width <= 700;
  if (!mobile) {
    await expect(scene).toHaveAttribute("data-motion", "playing");
    await expect.poll(animationState).toBe("running");
    const initial = await phone.evaluate(element => getComputedStyle(element).translate);
    await expect.poll(() => phone.evaluate(element => getComputedStyle(element).translate)).not.toBe(initial);
    await scene.getByRole("button", { name: "Приостановить анимацию телефона" }).click();
    await expect.poll(animationState).toBe("paused");
    await expect(scene).toHaveAttribute("data-motion", "paused");
    await scene.getByRole("button", { name: "Включить анимацию телефона" }).click();
    await page.getByRole("heading", { name: "Tappix", exact: true }).click();
    await scene.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await expect.poll(animationState).toBe("running");
  } else {
    expect(await phone.evaluate(element => getComputedStyle(element).animationName)).toBe("none");
  }
  await scene.screenshot({ path: testInfo.outputPath("phone-scene.png"), animations: "disabled" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(scene).toHaveAttribute("data-motion", "paused");
  expect(await phone.evaluate(element => getComputedStyle(element).animationName)).toBe("none");
  await scene.getByRole("button", { name: "Показать QR в примере" }).click();
  await expect(scene.getByText("Рабочий код доступен в карте гостя.")).toBeVisible();
  expect(await scene.locator("#hero-qr-preview").evaluate(element => getComputedStyle(element).animationName)).toBe("none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
