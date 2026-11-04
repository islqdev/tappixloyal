import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

  test("switches catalog prices without changing the current subscription", async () => {
    render(<SubscriptionPage />);
    const annual = await screen.findByRole("button", { name: "За год" });
    await userEvent.click(annual);
    expect(annual).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Ежемесячно" })).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByText(/99\s*900 ₸/)).toBeInTheDocument();
    expect(screen.getByText(/7\s*990 KZT \/ месяц/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ежемесячно" }));
    expect(await screen.findByText(/9\s*990 ₸/)).toBeInTheDocument();
  });

  test.each([
    ["trial", "Пробный период", "Пробный период до", "Активировать тариф", "активация тарифа"],
    ["active", "Активна", "Период действует до", "Продлить тариф", "продление тарифа"],
    ["expired", "Истекла", "Период завершён", "Продлить тариф", "продление тарифа"],
    ["cancelled", "Отменена", "Конец расчётного периода", "Возобновить тариф", "возобновление тарифа"],
    ["past_due", "Просрочена", "Конец расчётного периода", "Уточнить оплату", "оплата тарифа"],
  ])("offers a same-tier contact action with truthful %s wording", async (status, statusLabel, dateLabel, action, subject) => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/subscription" ? {
      plan: "Start", tier: "starter", status, amount: 7990, currency: "KZT", billingPeriod: "monthly",
      currentPeriodEndsAt: "2026-10-20T12:00:00Z", remainingDays: 1,
    } : []));
    render(<SubscriptionPage />);
    const current = (await screen.findByText("Текущий тариф")).closest(".current-plan-card")!;
    expect(within(current as HTMLElement).getByText(statusLabel, { exact: true })).toBeInTheDocument();
    expect(within(current as HTMLElement).getByText(dateLabel, { exact: false })).toHaveTextContent("20.10.2026");
    expect(screen.queryByText("Следующее продление")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Подключён" })).not.toBeInTheDocument();

    const card = (await screen.findByRole("heading", { name: "Start", level: 3 })).closest("article")!;
    const contact = within(card).getByRole("link", { name: action });
    const request = new URL(contact.getAttribute("href")!);
    expect(request.protocol).toBe("mailto:");
    expect(request.pathname).toBe("hello@tappix.kz");
    expect(request.searchParams.get("subject")).toBe(`Tappix: ${subject} Start (ежемесячная оплата)`);
    await userEvent.click(screen.getByRole("button", { name: "За год" }));
    expect(new URL(contact.getAttribute("href")!).searchParams.get("subject")).toBe(`Tappix: ${subject} Start (годовая оплата)`);
    const change = screen.getByRole("link", { name: "Написать о смене тарифа" });
    expect(new URL(change.getAttribute("href")!).searchParams.get("subject")).toBe("Tappix: смена тарифа на Pro (годовая оплата)");
    if (status === "trial") {
      expect(within(current as HTMLElement).getByText("Пробный доступ")).toBeInTheDocument();
      expect(within(current as HTMLElement).queryByText(/KZT|₸/)).not.toBeInTheDocument();
    } else {
      expect(within(current as HTMLElement).getByText(/7\s*990 KZT \/ месяц/)).toBeInTheDocument();
    }
  });

  test.each([14990, 0])("does not present the stored trial amount %d as a payment or activation price", async (amount) => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/subscription" ? {
      plan: "Pro", tier: "growth", status: "trial", amount, currency: "KZT", billingPeriod: "monthly",
      currentPeriodEndsAt: "2027-01-22T00:00:00Z", remainingDays: 90,
    } : []));
    render(<SubscriptionPage />);
    const current = (await screen.findByText("Текущий тариф")).closest(".current-plan-card")!;
    expect(within(current as HTMLElement).getByText("Пробный доступ")).toBeInTheDocument();
    expect(within(current as HTMLElement).queryByText(/KZT|₸/)).not.toBeInTheDocument();
    expect(screen.getByText("Стоимость после активации")).toBeInTheDocument();
    const catalog = (await screen.findByRole("heading", { name: "Pro", level: 3 })).closest("article")!;
    expect(within(catalog).getByText(/14\s*990 ₸/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "За год" }));
    expect(within(catalog).getByText(/149\s*900 ₸/)).toBeInTheDocument();
    expect(within(current as HTMLElement).getByText("Пробный доступ")).toBeInTheDocument();
    expect(screen.queryByText(/Следующее продление|Следующее списание/)).not.toBeInTheDocument();
  });

  test.each(["trial", "active", "expired", "cancelled", "past_due"])("does not invent a trial or date when the %s end date is missing", async (status) => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/subscription" ? {
      plan: "Start", tier: "starter", status, amount: 7990, currency: "KZT", billingPeriod: "monthly",
    } : []));
    render(<SubscriptionPage />);
    expect(await screen.findByText("Дата не указана")).toBeInTheDocument();
    expect(screen.queryByText(/дней осталось/)).not.toBeInTheDocument();
    if (status !== "trial") expect(screen.queryByText("Пробный период")).not.toBeInTheDocument();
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
