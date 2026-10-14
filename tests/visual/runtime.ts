import { createRequire } from "node:module";
import type { FullConfig } from "@playwright/test";

export default function checkRuntime(config: FullConfig) {
  const require = createRequire(config.configFile!);
  const version = require("@playwright/test/package.json").version;
  if (process.platform !== "linux" || process.arch !== "x64" || version !== "1.62.1") {
    throw new Error("Visual baselines require Linux x64 and Playwright 1.62.1. Run npm run test:visual (Docker).");
  }
  if (process.env.CI && config.updateSnapshots !== "none") {
    throw new Error("CI must compare committed visual baselines, never update them.");
  }
}
