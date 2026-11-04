import { expect, test } from "@playwright/test";
import { openSettledPage, ownerStorageState } from "./helpers/business-page";

const routes = [
  "/", "/customers", "/scanner", "/loyalty", "/campaigns", "/analytics",
  "/employees", "/branches", "/devices", "/settings", "/subscription", "/reports",
] as const;

let ownerState: Awaited<ReturnType<typeof ownerStorageState>>;
test.beforeAll(async ({ browser, baseURL }) => { ownerState = await ownerStorageState(browser, baseURL); });
test.use({ storageState: async ({}, use) => { await use(ownerState); } });

test("main owner sections fit the viewport and expose visible keyboard targets", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("mobile-"), "Mobile navigation gate");
  for (const route of routes) {
    await openSettledPage(page, route);
    const layout = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
    }));
    expect(layout.content, `${route} has horizontal overflow`).toBeLessThanOrEqual(layout.viewport + 1);

    const focused = new Set<string>();
    for (let step = 0; step < 10; step += 1) {
      await page.keyboard.press("Tab");
      const readTarget = () => page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body) return null;
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          key: `${element.tagName}:${element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 40) || element.id}`,
          visible: style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0,
          inside: box.right >= 0 && box.left <= innerWidth && box.bottom >= 0 && box.top <= innerHeight,
          bounds: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
          viewport: { width: innerWidth, height: innerHeight },
        };
      });
      const target = await readTarget();
      if (!target) {
        expect(focused.size, `${route}: Tab returned to body before reaching two controls`).toBeGreaterThan(1);
        break;
      }
      expect(target?.visible, `${route}: focused control is hidden (${JSON.stringify(target)})`).toBe(true);
      await expect.poll(async () => (await readTarget())?.inside, {
        message: `${route}: focused control must scroll into the viewport (${JSON.stringify(target)})`,
        timeout: 1_000,
      }).toBe(true);
      focused.add(target!.key);
    }
    expect(focused.size, `${route}: keyboard focus does not advance`).toBeGreaterThan(1);
  }
});
