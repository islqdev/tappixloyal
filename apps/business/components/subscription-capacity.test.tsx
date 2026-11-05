import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (...args: unknown[]) => api(...args), API_URL: "/api/v1" }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

import { SubscriptionCapacity } from "./subscription-capacity";
import { SubscriptionPage } from "./subscription-page";

function capacity() {
  return {
    asOf: "2026-10-24T10:00:00Z", subscriptionStatus: "active", readOnly: false,
    items: [
      { code: "customers", enabled: true, limit: 1000, used: 250, remaining: 750, state: "available", source: "plan", overrideEndsAt: null },
      { code: "staff", enabled: true, limit: 10, used: 3, remaining: 7, state: "available", source: "plan", overrideEndsAt: null },
      { code: "branches", enabled: true, limit: 2, used: 1, remaining: 1, state: "available", source: "plan", overrideEndsAt: null },
      { code: "smart_links", enabled: true, limit: 5, used: 2, remaining: 3, state: "available", source: "plan", overrideEndsAt: null },
      { code: "messages_monthly", enabled: true, limit: 100, used: 25, remaining: 75, state: "available", source: "plan", overrideEndsAt: null,
        period: { from: "2026-10-01T00:00:00Z", to: "2026-11-01T00:00:00Z", timezone: "UTC" } },
    ],
  };
}

function row(name: string) {
  return within(screen.getByRole("heading", { name, level: 3 }).closest("li")!);
}

function changeItem(code: string, changes: Record<string, unknown>) {
  const data = capacity();
  return { ...data, items: data.items.map<Record<string, unknown>>(item => item.code === code ? { ...item, ...changes } : item) };
}

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>(done => { resolve = done; });
  return { promise, resolve };
}

describe("SubscriptionCapacity", () => {
  beforeEach(() => {
    api.mockReset().mockResolvedValue(capacity());
  });
  afterEach(() => vi.unstubAllGlobals());

  test("shows actual use, limit and remaining for all five resources with counting definitions", async () => {
    render(<SubscriptionCapacity />);
    expect(screen.getByRole("heading", { name: "Лимиты компании", level: 2 })).toBeInTheDocument();
    await screen.findByRole("heading", { name: "Клиенты", level: 3 });
    expect(api).toHaveBeenCalledWith("/subscription/capacity", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(row("Клиенты").getByText("250")).toBeInTheDocument();
    expect(row("Клиенты").getByText(/1\s000/)).toBeInTheDocument();
    expect(row("Клиенты").getByText("750")).toBeInTheDocument();
    expect(screen.getAllByText("Использовано")).toHaveLength(4);
    expect(screen.getAllByText("Лимит")).toHaveLength(5);
    expect(screen.getAllByText("Осталось")).toHaveLength(4);
    expect(row("Сотрудники").getByText(/включая заблокированных/)).toBeInTheDocument();
    expect(row("Смарт-ссылки").getByText(/включая неактивные/)).toBeInTheDocument();
    expect(row("Уведомления").getByText("Создано за месяц")).toBeInTheDocument();
    expect(row("Уведомления").getByText(/Все статусы, включая очередь и ошибки/)).toBeInTheDocument();
    expect(row("Уведомления").getByText("Остаток по тарифу")).toBeInTheDocument();
    expect(screen.getByText(/не число успешных доставок/)).toBeInTheDocument();
    expect(screen.getByText(/не является жёстким ограничением отправок или расходов/)).toBeInTheDocument();
    expect(screen.getByText(/не подключает платные сервисы/)).toBeInTheDocument();
    expect(screen.queryByText("Индивидуальные условия")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Обсудить лимиты" })).toHaveAttribute("href", expect.stringContaining("mailto:hello@tappix.kz"));
  });

  test("starts without invented usage and disables refresh while loading", async () => {
    const pending = deferred();
    api.mockReturnValue(pending.promise);
    render(<SubscriptionCapacity />);
    expect(screen.getByRole("status")).toHaveTextContent("Загружаем лимиты");
    expect(screen.queryByText("0")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Клиенты" })).not.toBeInTheDocument();
    const refresh = screen.getByRole("button", { name: "Обновить лимиты" });
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute("title", "Обновить лимиты");
    await act(async () => pending.resolve(capacity()));
    expect(refresh).toBeEnabled();
  });

  test("keeps the current plan and capabilities visible when capacity fails independently", async () => {
    api.mockImplementation((path: string) => {
      if (path === "/subscription/capacity") return Promise.reject(new Error("private server detail"));
      if (path === "/modules") return Promise.resolve([]);
      return Promise.resolve({ plan: "Start", tier: "starter", status: "active", amount: 7990, currency: "KZT" });
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => ({ success: false }) }));
    render(<SubscriptionPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить лимиты");
    expect(screen.getByText("Текущий тариф")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Что доступно по подписке" })).toBeInTheDocument();
    expect(screen.getByText(/Стандартные условия тарифов/)).toBeInTheDocument();
    expect(screen.queryByText("private server detail")).not.toBeInTheDocument();
    const current = screen.getByText("Текущий тариф");
    const limits = screen.getByRole("heading", { name: "Лимиты компании" });
    const capabilities = screen.getByRole("heading", { name: "Что доступно по подписке" });
    expect(current.compareDocumentPosition(limits) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(limits.compareDocumentPosition(capabilities) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("marks permanent and temporary overrides and formats complete dates in the supplied timezone", async () => {
    const data = changeItem("customers", { limit: 2000, remaining: 1750, source: "override", overrideEndsAt: "2026-10-31T21:30:00Z" });
    data.items = data.items.map(item => item.code === "staff" ? { ...item, source: "override" } : item.code === "messages_monthly" ? {
      ...item, period: { from: "2026-09-30T19:00:00Z", to: "2026-10-31T19:00:00Z", timezone: "Asia/Almaty" },
    } : item);
    api.mockResolvedValue(data);
    render(<SubscriptionCapacity />);
    await screen.findByRole("heading", { name: "Клиенты" });
    expect(row("Клиенты").getByText("Индивидуальные условия")).toBeInTheDocument();
    expect(row("Клиенты").getByText(/1\s750/)).toBeInTheDocument();
    const expiry = row("Клиенты").getByText(/01.11.2026, 02:30/);
    expect(expiry).toHaveAttribute("datetime", "2026-10-31T21:30:00Z");
    expect(expiry.closest("p")).toHaveTextContent("Asia/Almaty");
    expect(row("Сотрудники").getByText("Индивидуальные условия")).toBeInTheDocument();
    expect(row("Сотрудники").queryByText(/До /)).not.toBeInTheDocument();
    const messages = row("Уведомления");
    expect(messages.getByText(/01.10.2026, 00:00/)).toHaveAttribute("datetime", "2026-09-30T19:00:00Z");
    expect(messages.getByText(/01.11.2026, 00:00/)).toHaveAttribute("datetime", "2026-10-31T19:00:00Z");
    expect(messages.getByText(/не включительно/)).toHaveTextContent("Asia/Almaty");
  });

  test("shows unlimited only for explicit unlimited state and never infers it for a disabled null limit", async () => {
    const data = changeItem("customers", { limit: null, remaining: null, used: 3000, state: "unlimited" });
    data.items = data.items.map(item => item.code === "staff" ? { ...item, enabled: false, limit: null, remaining: 0, state: "disabled" } : item);
    api.mockResolvedValue(data);
    render(<SubscriptionCapacity />);
    await screen.findByRole("heading", { name: "Клиенты" });
    expect(row("Клиенты").getByText("Без лимита")).toBeInTheDocument();
    expect(row("Клиенты").getByText(/3\s000/)).toBeInTheDocument();
    expect(row("Сотрудники").getByText("Недоступно")).toBeInTheDocument();
    expect(row("Сотрудники").getByText("3")).toBeInTheDocument();
    expect(row("Сотрудники").getByText("0")).toBeInTheDocument();
    expect(row("Сотрудники").queryByText("Без лимита")).not.toBeInTheDocument();
  });

  test("preserves a disabled zero override without hiding previously used messages", async () => {
    api.mockResolvedValue(changeItem("messages_monthly", { limit: 0, remaining: 0, enabled: false, source: "override", state: "disabled" }));
    render(<SubscriptionCapacity />);
    await screen.findByRole("heading", { name: "Уведомления" });
    expect(row("Уведомления").getByText("25")).toBeInTheDocument();
    expect(row("Уведомления").getAllByText("0")).toHaveLength(2);
    expect(row("Уведомления").getByText("Не предусмотрено условиями")).toBeInTheDocument();
    expect(row("Уведомления").getByText("Индивидуальные условия")).toBeInTheDocument();
  });

  test.each([[10, 10], [10, 12], [0, 0]])("renders an exhausted limit %i with actual use %i, not a capped value", async (limit, used) => {
    api.mockResolvedValue(changeItem("staff", { limit, used, remaining: 0, state: "exhausted" }));
    render(<SubscriptionCapacity />);
    await screen.findByRole("heading", { name: "Сотрудники" });
    expect(row("Сотрудники").getByText("Лимит исчерпан")).toBeInTheDocument();
    expect(row("Сотрудники").getAllByText(String(used)).length).toBeGreaterThan(0);
    expect(row("Сотрудники").getAllByText("0").length).toBeGreaterThan(0);
    if (used > limit) expect(row("Сотрудники").getByText("Выше лимита на 2")).toBeInTheDocument();
  });

  test("keeps remaining quota visible but warns it does not restore an expired subscription", async () => {
    api.mockResolvedValue({ ...capacity(), subscriptionStatus: "expired", readOnly: true });
    render(<SubscriptionCapacity />);
    const notice = await screen.findByRole("note");
    expect(notice).toHaveTextContent("Только просмотр");
    expect(notice).toHaveTextContent("Подписка завершена");
    expect(notice).toHaveTextContent("Остатки лимитов не возобновляют доступ к изменениям");
    expect(row("Клиенты").getByText("750")).toBeInTheDocument();
  });

  test("does not guess a monthly period when the optional period is absent", async () => {
    api.mockResolvedValue(changeItem("messages_monthly", { period: undefined }));
    render(<SubscriptionCapacity />);
    expect(await screen.findByText("Период не указан")).toBeInTheDocument();
    expect(screen.queryByText(/01.10.2026/)).not.toBeInTheDocument();
  });

  const malformed: [string, () => unknown][] = [
    ["null", () => null], ["missing payload", () => undefined], ["empty payload", () => ({})],
    ["wrapped envelope instead of data", () => ({ success: true, data: capacity() })],
    ["missing timestamp", () => ({ ...capacity(), asOf: undefined })],
    ["invalid timestamp", () => ({ ...capacity(), asOf: "invalid" })],
    ["nonexistent calendar date", () => ({ ...capacity(), asOf: "2026-02-30T10:00:00Z" })],
    ["timestamp without timezone", () => ({ ...capacity(), asOf: "2026-10-24T10:00:00" })],
    ["missing readOnly", () => ({ ...capacity(), readOnly: undefined })],
    ["missing subscription status", () => ({ ...capacity(), subscriptionStatus: undefined })],
    ["missing resource", () => ({ ...capacity(), items: capacity().items.slice(1) })],
    ["duplicate resource", () => ({ ...capacity(), items: [...capacity().items.slice(1), capacity().items[1]] })],
    ["unknown resource", () => changeItem("customers", { code: "unknown" })],
    ["missing usage", () => changeItem("customers", { used: undefined })],
    ["negative usage", () => changeItem("customers", { used: -1 })],
    ["fractional usage", () => changeItem("customers", { used: 1.5 })],
    ["nonfinite usage", () => changeItem("customers", { used: Infinity })],
    ["missing limit", () => changeItem("customers", { limit: undefined })],
    ["missing remaining", () => changeItem("customers", { remaining: undefined })],
    ["negative remaining", () => changeItem("customers", { remaining: -1 })],
    ["unknown state", () => changeItem("customers", { state: "unknown" })],
    ["unknown source", () => changeItem("customers", { source: "unknown" })],
    ["array instead of source", () => changeItem("customers", { source: ["plan"] })],
    ["missing enabled", () => changeItem("customers", { enabled: undefined })],
    ["available but disabled", () => changeItem("customers", { enabled: false })],
    ["unlimited with finite limit", () => changeItem("customers", { state: "unlimited", remaining: null })],
    ["null available limit", () => changeItem("customers", { limit: null })],
    ["missing override expiry", () => changeItem("customers", { overrideEndsAt: undefined })],
    ["invalid override expiry", () => changeItem("customers", { source: "override", overrideEndsAt: "bad" })],
    ["override expiry on plan limits", () => changeItem("customers", { overrideEndsAt: "2026-10-31T21:30:00Z" })],
    ["inconsistent remaining count", () => changeItem("customers", { remaining: 999 })],
    ["invalid period", () => changeItem("messages_monthly", { period: { from: "bad", to: "bad", timezone: "UTC" } })],
    ["unknown timezone", () => changeItem("messages_monthly", { period: { from: "2026-10-01T00:00:00Z", to: "2026-11-01T00:00:00Z", timezone: "unknown" } })],
    ["reversed period", () => changeItem("messages_monthly", { period: { from: "2026-11-01T00:00:00Z", to: "2026-10-01T00:00:00Z", timezone: "UTC" } })],
  ];

  test.each(malformed)("fails closed for %s without presenting partial quotas", async (_name, data) => {
    api.mockResolvedValue(data());
    render(<SubscriptionCapacity />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить лимиты");
    expect(screen.getByRole("button", { name: "Повторить загрузку" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Клиенты" })).not.toBeInTheDocument();
    expect(screen.queryByText("Без лимита")).not.toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  test("retries a failed request using the existing endpoint", async () => {
    api.mockRejectedValueOnce(new Error("500 internal error")).mockResolvedValue(capacity());
    render(<SubscriptionCapacity />);
    await userEvent.click(await screen.findByRole("button", { name: "Повторить загрузку" }));
    expect(await screen.findByRole("heading", { name: "Клиенты" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api).toHaveBeenCalledTimes(2);
  });

  test("refreshes counts, lifecycle and timestamp; a later failed refresh removes stale quotas", async () => {
    const changed = { ...changeItem("customers", { used: 1001, remaining: 0, state: "exhausted" }), readOnly: true, subscriptionStatus: "expired", asOf: "2026-10-24T11:00:00Z" };
    api.mockResolvedValueOnce(capacity()).mockResolvedValueOnce(changed).mockRejectedValueOnce(new Error("offline"));
    render(<SubscriptionCapacity />);
    await screen.findByRole("heading", { name: "Клиенты" });
    const refresh = screen.getByRole("button", { name: "Обновить лимиты" });
    refresh.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("note")).toHaveTextContent("Подписка завершена");
    expect(row("Клиенты").getByText(/1\s001/)).toBeInTheDocument();
    expect(screen.queryByText("750")).not.toBeInTheDocument();
    expect(screen.getByText(/24.10.2026, 11:00/)).toHaveAttribute("datetime", changed.asOf);
    await userEvent.click(refresh);
    await screen.findByRole("alert");
    expect(screen.queryByRole("heading", { name: "Клиенты" })).not.toBeInTheDocument();
  });

  test("cancels the in-flight request on unmount", () => {
    api.mockReturnValue(deferred().promise);
    const { unmount } = render(<SubscriptionCapacity />);
    const signal = api.mock.calls[0][1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });
});
