import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string) => api(path), API_URL: "http://localhost:8080/api/v1" }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

import { SubscriptionPage } from "./subscription-page";

describe("SubscriptionPage", () => {
  beforeEach(() => {
    api.mockReset();
    api.mockImplementation((path: string) => {
      if (path === "/subscription") return Promise.resolve({ plan: "Start", tier: "starter", status: "active", amount: 7990, currency: "KZT", billingPeriod: "monthly" });
      if (path === "/modules") return Promise.resolve([
        { code: "crm", name: "CRM", enabled: true, available: true, requiredPlan: "Start" },
        { code: "api", name: "API", enabled: true, available: true, requiredPlan: "Business" },
      ]);
      return Promise.reject(new Error(`Unexpected ${path}`));
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: () => Promise.resolve({ success: true, data: [
      { id: "starter", name: "Start", monthlyPrice: 9990, annualPrice: 99900, description: "Start" },
      { id: "growth", name: "Pro", monthlyPrice: 14990, annualPrice: 149900, description: "Pro" },
    ] }) }));
  });

  test("keeps the subscribed amount separate from the new catalog price", async () => {
    render(<SubscriptionPage />);
    expect(await screen.findByText(/7\s*990 KZT \/ месяц/)).toBeInTheDocument();
    expect(await screen.findByText(/9\s*990 ₸/)).toBeInTheDocument();
    expect(screen.getByText("Доступные модули: 1")).toBeInTheDocument();
    expect(screen.queryByText("API")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Написать о смене тарифа" })).toHaveAttribute("href", expect.stringContaining("mailto:hello@tappix.kz"));
  });

  test("does not repeat unverified scale or annual discount promises from catalog copy", async () => {
    vi.mocked(fetch).mockResolvedValue({ json: () => Promise.resolve({ success: true, data: [
      { id: "pro", name: "Business", monthlyPrice: 24990, annualPrice: 299880, description: "До 100 филиалов без ограничений" },
    ] }) } as Response);
    render(<SubscriptionPage />);
    expect(await screen.findByText("Подключение по согласованию")).toBeInTheDocument();
    expect(screen.getByText("Расширение после проверки нагрузки")).toBeInTheDocument();
    expect(screen.queryByText(/100 филиалов|без ограничений|2 месяца бесплатно/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "За год" })).toHaveAttribute("aria-pressed", "false");
  });
});
