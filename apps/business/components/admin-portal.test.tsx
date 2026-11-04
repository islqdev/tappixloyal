import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { OFFLINE_MESSAGE } from "@/lib/api";
import { AdminPortal } from "./admin-portal";

vi.mock("./platform-activity", () => ({ PlatformActivity: () => null }));
vi.mock("./platform-attention", () => ({ PlatformAttention: () => null }));
vi.mock("./platform-company-workspace", () => ({ PlatformCompanyWorkspace: () => null }));
vi.mock("./company-provisioning-wizard", () => ({ CompanyProvisioningWizard: () => null }));

describe("AdminPortal founder overview", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("explains the platform with company, guest, subscription, and attention totals", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      const data = path.endsWith("/admin/dashboard")
        ? { companies: 3, customers: 47, activeSubscriptions: 2, monthlyRevenue: 0 }
        : path.endsWith("/admin/companies")
          ? [
              { id: "a", name: "Alpha Coffee", slug: "alpha", status: "active", customers: 30, plan: "growth", subscriptionStatus: "active", periodEndsAt: "2026-12-01T00:00:00Z" },
              { id: "b", name: "Beta Bakery", slug: "beta", status: "active", customers: 17, plan: "starter", subscriptionStatus: "trial", periodEndsAt: "2026-11-10T00:00:00Z" },
              { id: "c", name: "Gamma Salon", slug: "gamma", status: "blocked", customers: 0, plan: "starter", subscriptionStatus: "expired", periodEndsAt: "2026-10-01T00:00:00Z" },
            ]
          : [];
      return new Response(JSON.stringify({ success: true, data }));
    }));

    render(<AdminPortal />);

    const summary = within(await screen.findByRole("region", { name: "Состояние платформы" }));
    expect(summary.getByText("Всего компаний").parentElement).toHaveTextContent("3");
    expect(summary.getByText("Активные компании").parentElement).toHaveTextContent("2");
    expect(summary.getByText("Гости во всех компаниях").parentElement).toHaveTextContent("47");
    expect(summary.getByText("Активные подписки").parentElement).toHaveTextContent("2");
    expect(summary.getByText("Требуют внимания").parentElement).toHaveTextContent("1");

    const companies = within(screen.getByRole("region", { name: "Компании по числу гостей" }));
    const rows = companies.getAllByRole("row");
    expect(rows[1]).toHaveTextContent("Alpha Coffee");
    expect(rows[1]).toHaveTextContent("30");
    expect(rows[2]).toHaveTextContent("Beta Bakery");
    expect(rows[2]).toHaveTextContent("17");
    expect(rows[3]).toHaveTextContent("Gamma Salon");
  });

  it("paginates the company directory instead of rendering the whole portfolio", async () => {
    const companyList = Array.from({ length: 27 }, (_, index) => ({
      id: `company-${index + 1}`,
      name: `Company ${String(index + 1).padStart(2, "0")}`,
      slug: `company-${index + 1}`,
      status: "active",
      customers: index,
      plan: "starter",
      subscriptionStatus: "active",
    }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const data = String(input).endsWith("/admin/dashboard")
        ? { companies: 27, customers: 351, activeSubscriptions: 27, monthlyRevenue: 0 }
        : String(input).endsWith("/admin/companies") ? companyList : [];
      return new Response(JSON.stringify({ success: true, data }));
    }));
    const user = userEvent.setup();
    render(<AdminPortal />);
    await user.click(await screen.findByRole("button", { name: "Компании" }));
    expect(screen.getByText("1–25 из 27")).toBeVisible();
    expect(screen.getAllByRole("row")).toHaveLength(26);
    expect(screen.queryByText("Company 26")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Следующая страница компаний" }));
    expect(screen.getByText("26–27 из 27")).toBeVisible();
    expect(screen.getByText("Company 26")).toBeVisible();
    expect(screen.getAllByRole("row")).toHaveLength(3);
  });
});

describe("AdminPortal logout", () => {
  const replace = vi.fn();
  const revoke = vi.fn<(signal?: AbortSignal | null) => Promise<Response>>();

  beforeEach(() => {
    replace.mockReset();
    revoke.mockReset();
    const testWindow = Object.create(window);
    Object.defineProperty(testWindow, "location", { value: { ...window.location, replace } });
    vi.stubGlobal("window", testWindow);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/auth/logout?aud=platform")) return revoke(init?.signal);
      if (path.includes("/auth/")) throw new Error(`Unexpected auth request: ${path}`);
      const data = path.endsWith("/admin/dashboard")
        ? { companies: 0, customers: 0, activeSubscriptions: 0, monthlyRevenue: 0 }
        : [];
      return new Response(JSON.stringify({ success: true, data }));
    }));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  test.each(["network", "503", "403", "invalid-success"])("%s retains the console, shows retry, and navigates only on confirmed success", async failure => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    revoke.mockImplementationOnce(async () => {
      await pending;
      if (failure === "network") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ success: failure === "invalid-success" }), {
        status: failure === "invalid-success" ? 200 : Number(failure),
      });
    });
    render(<AdminPortal />);
    const button = await screen.findByRole("button", { name: "Выйти" });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(revoke).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
    expect(replace).not.toHaveBeenCalled();

    await act(async () => finish());
    expect(await screen.findByRole("alert")).toHaveTextContent(failure === "network" ? OFFLINE_MESSAGE : "Не удалось выйти");
    expect(button).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Обзор" })).toBeVisible();
    expect(replace).not.toHaveBeenCalled();

    let succeed!: (response: Response) => void;
    revoke.mockReturnValueOnce(new Promise(resolve => { succeed = resolve; }));
    await userEvent.click(screen.getByRole("button", { name: "Повторить выход" }));
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(replace).not.toHaveBeenCalled();

    await act(async () => succeed(new Response(JSON.stringify({ success: true, data: { loggedOut: true } }))));
    expect(replace).toHaveBeenCalledExactlyOnceWith("/login");
    expect(button).toBeDisabled();
  });

  test("a hung logout times out, enables retry, and never navigates before success", async () => {
    revoke.mockImplementationOnce(signal => new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    render(<AdminPortal />);
    const button = await screen.findByRole("button", { name: "Выйти" });
    vi.useFakeTimers();
    fireEvent.click(button);
    expect(button).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не подтвердил выход вовремя");
    expect(button).toBeEnabled();
    expect(replace).not.toHaveBeenCalled();

    revoke.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { loggedOut: true } })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Повторить выход" })));
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(replace).toHaveBeenCalledExactlyOnceWith("/login");
  });
});

describe("AdminPortal subscription management", () => {
  const catalog = [
    { code: "starter", name: "Start", monthlyPrice: 9990, currency: "KZT", status: "active" },
    { code: "growth", name: "Pro", monthlyPrice: 14990, currency: "KZT", status: "active" },
    { code: "pro", name: "Business", monthlyPrice: 24990, currency: "KZT", status: "active" },
  ];
  let company = { id: "trial-company", name: "Trial cafe", slug: "trial-cafe", status: "active", customers: 0, plan: "growth", subscriptionStatus: "trial", periodEndsAt: "2026-10-31T12:00:00Z" };
  const subscriptionUpdates = vi.fn();
  const statusUpdates = vi.fn();

  beforeEach(() => {
    company = { id: "trial-company", name: "Trial cafe", slug: "trial-cafe", status: "active", customers: 0, plan: "growth", subscriptionStatus: "trial", periodEndsAt: "2026-10-31T12:00:00Z" };
    subscriptionUpdates.mockReset();
    statusUpdates.mockReset();
    subscriptionUpdates.mockImplementation(input => ({ ...input, periodEndsAt: "2026-11-24T12:00:00Z" }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      let data: unknown;
      if (init?.method === "PATCH" && path.endsWith("/subscription")) {
        data = subscriptionUpdates(JSON.parse(init.body as string));
      } else if (init?.method === "PATCH" && path.endsWith("/status")) {
        data = statusUpdates(JSON.parse(init.body as string));
      } else if (path.endsWith("/admin/dashboard")) {
        data = { companies: 1, customers: 0, activeSubscriptions: 0, monthlyRevenue: 0 };
      } else if (path.endsWith("/admin/companies")) data = [company];
      else if (path.endsWith("/admin/plans")) data = catalog;
      else if (path.endsWith("/admin/support-sessions") || path.endsWith("/audit")) data = [];
      else throw new Error(`Unexpected request: ${path}`);
      return new Response(JSON.stringify({ success: true, data }));
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  async function openManagement() {
    const user = userEvent.setup();
    render(<AdminPortal />);
    await user.click(await screen.findByRole("button", { name: "Компании" }));
    await user.click(screen.getByRole("button", { name: "Управлять" }));
    return { user, modal: within(screen.getByRole("dialog")) };
  }

  it("explicitly activates the current plan with a reason and displays the returned end date", async () => {
    const { user, modal } = await openManagement();
    expect(modal.getByLabelText("Тариф")).toHaveValue("growth");
    await user.click(modal.getByRole("button", { name: "Активировать подписку" }));
    const confirmation = within(screen.getByRole("alertdialog"));
    expect(confirmation.getByText(/1 месяц/)).toBeVisible();
    const confirm = confirmation.getByRole("button", { name: "Подтвердить подписку" });
    expect(confirm).toBeDisabled();
    expect(subscriptionUpdates).not.toHaveBeenCalled();
    await user.type(confirmation.getByLabelText("Причина изменения"), "Согласован месячный доступ");
    await user.click(confirm);

    await waitFor(() => expect(subscriptionUpdates).toHaveBeenCalledOnce());
    expect(subscriptionUpdates).toHaveBeenCalledWith(expect.objectContaining({
      plan: "Pro", status: "active", billingPeriod: "monthly", reason: "Согласован месячный доступ",
    }));
    expect(statusUpdates).not.toHaveBeenCalled();
    expect(await screen.findByText(/Подписка активна до 24\.11\.2026/)).toBeVisible();
  });

  it("keeps plan selection local and cancelling confirmation makes no change", async () => {
    const { user, modal } = await openManagement();
    await user.selectOptions(modal.getByLabelText(/^Тариф/), "pro");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(subscriptionUpdates).not.toHaveBeenCalled();
    await user.click(modal.getByRole("button", { name: "Активировать подписку" }));
    const confirmation = within(screen.getByRole("alertdialog"));
    expect(confirmation.getByRole("heading")).toHaveTextContent("Business");
    await user.click(confirmation.getByRole("button", { name: "Отмена" }));
    expect(subscriptionUpdates).not.toHaveBeenCalled();
    expect(modal.getByLabelText("Тариф")).toHaveValue("pro");
  });

  it("keeps the Business code distinct from the Pro display name and supports a yearly term", async () => {
    company.plan = "pro";
    subscriptionUpdates.mockImplementation(input => ({ ...input, periodEndsAt: "2027-10-24T12:00:00Z" }));
    const { user, modal } = await openManagement();
    expect(modal.getByLabelText("Тариф")).toHaveValue("pro");
    await user.selectOptions(modal.getByLabelText("Срок подписки"), "yearly");
    await user.click(modal.getByRole("button", { name: "Активировать подписку" }));
    const confirmation = within(screen.getByRole("alertdialog"));
    expect(confirmation.getByText(/1 год/)).toBeVisible();
    await user.type(confirmation.getByLabelText("Причина изменения"), "Согласован годовой доступ");
    await user.click(confirmation.getByRole("button", { name: "Подтвердить подписку" }));
    expect(subscriptionUpdates).toHaveBeenCalledWith(expect.objectContaining({ plan: "Business", billingPeriod: "yearly" }));
    expect(await screen.findByText(/Подписка активна до 24\.10\.2027/)).toBeVisible();
  });

  it("unblocks the company separately without changing the subscription", async () => {
    company.status = "blocked";
    const { user, modal } = await openManagement();
    await user.click(modal.getByRole("button", { name: "Разблокировать компанию" }));
    const confirmation = within(screen.getByRole("alertdialog"));
    expect(confirmation.getByText(/Срок подписки не изменится/)).toBeVisible();
    await user.type(confirmation.getByLabelText("Причина изменения"), "Проверка компании завершена");
    await user.click(confirmation.getByRole("button", { name: "Разблокировать компанию" }));
    expect(statusUpdates).toHaveBeenCalledWith({ status: "active", reason: "Проверка компании завершена" });
    expect(subscriptionUpdates).not.toHaveBeenCalled();
  });

  it.each(["active", "expired"])("shows the effective %s subscription separately and renews without unblocking the company", async subscriptionStatus => {
    company.status = "blocked";
    company.subscriptionStatus = subscriptionStatus;
    company.periodEndsAt = subscriptionStatus === "active" ? "2026-11-01T12:00:00Z" : "2026-10-01T12:00:00Z";
    const { user, modal } = await openManagement();
    expect(modal.getByText("Статус подписки").parentElement).toHaveTextContent(subscriptionStatus === "active" ? "Активна" : "Истекла");
    expect(modal.getByText("Действует до").parentElement).toHaveTextContent(subscriptionStatus === "active" ? "01.11.2026" : "01.10.2026");
    expect(modal.getByText("Статус компании").parentElement).toHaveTextContent("Заблокирована");
    await user.click(modal.getByRole("button", { name: "Продлить подписку" }));
    const confirmation = within(screen.getByRole("alertdialog"));
    await user.type(confirmation.getByLabelText("Причина изменения"), "Согласован новый месяц доступа");
    await user.click(confirmation.getByRole("button", { name: "Подтвердить подписку" }));
    expect(subscriptionUpdates).toHaveBeenCalledWith(expect.objectContaining({ plan: "Pro", status: "active", billingPeriod: "monthly" }));
    expect(statusUpdates).not.toHaveBeenCalled();
    expect(company.status).toBe("blocked");
  });
});

describe("AdminPortal loading", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows a retriable loading error instead of treating a failed dashboard as denied access", async () => {
    let dashboardAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/admin/dashboard")) {
        if (++dashboardAttempts === 1) return new Response(JSON.stringify({ success: false, error: { message: "Не удалось загрузить показатели" } }), { status: 503 });
        return new Response(JSON.stringify({ success: true, data: { companies: 0, customers: 0, activeSubscriptions: 0, monthlyRevenue: 0 } }));
      }
      return new Response(JSON.stringify({ success: true, data: [] }));
    }));
    const user = userEvent.setup();
    render(<AdminPortal />);
    expect(await screen.findByText("Не удалось загрузить панель")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Не удалось загрузить показатели");
    expect(screen.queryByText("Доступ не подтверждён")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Повторить загрузку" }));
    expect(await screen.findByRole("heading", { name: "Обзор" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("AdminPortal subscription totals", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function openRevenue(metadata: Record<string, unknown>) {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const data = String(input).endsWith("/admin/dashboard")
        ? { companies: 3, customers: 0, activeSubscriptions: 3, monthlyRevenue: 2100, ...metadata }
        : [];
      return new Response(JSON.stringify({ success: true, data }));
    }));
    const user = userEvent.setup();
    render(<AdminPortal />);
    await user.click(await screen.findByRole("button", { name: "Подписки и оплаты" }));
  }

  it("shows monthly contract values separately by currency with exclusions and no claim of received payments", async () => {
    await openRevenue({
      revenueBasis: "subscription_mrr", monthlyRevenueCurrency: "KZT",
      monthlyRevenueByCurrency: { KZT: 2100, USD: 120 }, monthlyRevenueExcludedSubscriptions: 1,
    });
    const metric = within(screen.getByText("Расчётная сумма подписок / мес.").closest("article")!);
    expect(metric.getByText("2 100 KZT")).toBeVisible();
    expect(metric.getByText("120 USD")).toBeVisible();
    expect(metric.getByText("Не включены подписки с нестандартным периодом: 1.")).toBeVisible();
    expect(metric.getByText("Данные о полученных оплатах отсутствуют.")).toBeVisible();
    expect(screen.queryByText(/Выручка, тарифы/)).not.toBeInTheDocument();
  });

  it("does not present an ambiguous legacy scalar as monthly receipts or as a monthly contract calculation", async () => {
    await openRevenue({});
    expect(screen.getByText("Расчёт недоступен")).toBeVisible();
    expect(screen.queryByText(/2\s100/)).not.toBeInTheDocument();
    expect(screen.getByText("Данные о полученных оплатах отсутствуют.")).toBeVisible();
  });

  it("distinguishes an empty calculation from an unavailable one", async () => {
    await openRevenue({ revenueBasis: "subscription_mrr", monthlyRevenueByCurrency: {}, monthlyRevenueExcludedSubscriptions: 0 });
    expect(screen.getByText("Нет сумм для расчёта")).toBeVisible();
    expect(screen.queryByText("Расчёт недоступен")).not.toBeInTheDocument();
    expect(screen.queryByText(/Не включены подписки/)).not.toBeInTheDocument();
  });
});
