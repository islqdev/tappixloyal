import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/visual",
  testMatch: "**/*.spec.ts",
  globalSetup: "./tests/visual/runtime.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 30_000,
  updateSnapshots: "none",
  snapshotPathTemplate: "{testDir}/baselines/{projectName}/{arg}{ext}",
  outputDir: "./tests/visual/artifacts/results",
  reporter: [["list"], ["html", { outputFolder: "tests/visual/artifacts/report", open: "never" }]],
  expect: {
    timeout: 8_000,
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      scale: "css",
      threshold: 0,
      maxDiffPixels: 0,
    },
  },
  use: {
    browserName: "chromium",
    headless: true,
    // Repaint complete tiles: incremental raster produced 3-8 changing corner pixels.
    launchOptions: { args: ["--disable-partial-raster"] },
    baseURL: "http://127.0.0.1:3107",
    locale: "ru-RU",
    timezoneId: "UTC",
    deviceScaleFactor: 1,
    contextOptions: { reducedMotion: "reduce" },
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: (["light", "dark"] as const).flatMap(colorScheme => [
    {
      name: `desktop-${colorScheme}`,
      use: { colorScheme, viewport: { width: 1440, height: 1000 } },
    },
    {
      name: `mobile-${colorScheme}`,
      use: { colorScheme, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
    },
  ]),
  webServer: {
    command: "node apps/business/.next/standalone/apps/business/server.js",
    url: "http://127.0.0.1:3107/login",
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      PORT: "3107",
      HOSTNAME: "127.0.0.1",
      NEXT_PUBLIC_API_URL: "/api/v1",
      NEXT_PUBLIC_POS_INTEGRATIONS_ENABLED: "false",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
