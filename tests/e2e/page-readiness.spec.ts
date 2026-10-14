import { expect, test, type Route } from "@playwright/test";
import { openSettledPage } from "./helpers/business-page";

const origin = "https://readiness.example.test";
const html = `<main class="product-shell" aria-busy="true">Loading</main><script>
fetch('/next?_rsc=prefetch');
fetch('/api/v1/content').then(() => {
  document.querySelector('main').setAttribute('aria-busy', 'false');
  document.querySelector('main').textContent = 'Ready';
});
</script>`;

for (const status of [200, 503]) {
  test(`page readiness waits for API ${status} but not speculative streams`, async ({ page }) => {
    const held: Route[] = [];
    let resolveApi: (route: Route) => void;
    const api = new Promise<Route>(resolve => { resolveApi = resolve; });
    await page.route(`${origin}/**`, route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/v1/content") { resolveApi(route); return; }
      if (path === "/next") { held.push(route); return; }
      return route.fulfill({ contentType: "text/html", body: html });
    });
    let settled = false;
    const result = openSettledPage(page, origin).then(() => { settled = true; return null; }, error => {
      settled = true;
      return error as Error;
    });
    try {
      const request = await api;
      await expect(page.locator("main")).toHaveAttribute("aria-busy", "true");
      expect(settled).toBe(false);
      await request.fulfill({ status, json: { success: status === 200 } });
      const error = await result;
      expect(held).toHaveLength(1);
      if (status === 200) {
        expect(error).toBeNull();
        await expect(page.locator("main")).toHaveText("Ready");
      } else {
        expect(error?.message).toContain("API server errors");
      }
    } finally {
      for (const route of held) await route.fulfill({ body: "" });
    }
  });
}
