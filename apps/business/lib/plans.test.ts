import { describe, expect, test } from "vitest";
import { fallbackPlans, isCommerciallyVisibleModule, planPresentation } from "./plans";

describe("commercial plans", () => {
  test("prices Start at 9 990 per month and ten months per year", () => {
    const start = fallbackPlans.find(plan => plan.id === "starter");
    expect(start?.monthlyPrice).toBe(9990);
    expect(start?.annualPrice).toBe(99900);
  });

  test("does not promise unfinished integrations or roles", () => {
    const features = Object.values(planPresentation).flatMap(plan => plan.features).join(" ");
    expect(features).not.toMatch(/Poster|WhatsApp|webhooks|расширенные роли/i);
    for (const code of ["api", "sms", "telegram", "integrations"]) {
      expect(isCommerciallyVisibleModule(code, false)).toBe(false);
    }
    expect(isCommerciallyVisibleModule("email", false)).toBe(true);
  });
});
