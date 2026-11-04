import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ api: vi.fn(), posEnabled: false }));
vi.mock("@/lib/api", () => ({ api: mocks.api }));
vi.mock("@/lib/pos-integrations", () => ({ get POS_INTEGRATIONS_ENABLED() { return mocks.posEnabled; } }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import { AnalyticsPage } from "./analytics-page";

function metric(value: number | null, previous: number | null = 0, scope = "company") {
  return { value, previous, scope, state: value === null ? "no_data" : "ready" };
}
function analytics(visits = 17) {
  return {
    period: { from: "2026-09-01T00:00:00+05:00", toExclusive: "2026-10-01T00:00:00+05:00", timezone: "Asia/Almaty" },
    previousPeriod: { from: "2026-08-02T00:00:00+05:00", toExclusive: "2026-09-01T00:00:00+05:00", timezone: "Asia/Almaty" },
    asOf: "2026-09-30T12:00:00+05:00", scope: { type: "company", branchId: null },
    metrics: {
      visits: metric(visits), activeGuests: metric(4, 2), returningGuests: metric(2, 1), returningShare: metric(50, 50),
      newRegistrations: metric(1), bonusCredited: metric(20), bonusDebited: metric(10), bonusBalance: metric(100, null), rewardsRedeemed: metric(1),
    },
    series: [{ date: "2026-09-30", visits, firstVisits: 1, repeatVisits: visits - 1 }],
    capabilities: { bonusRewards: true, bonusBalance: true, sales: false },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const paths = () => mocks.api.mock.calls.map(([path]) => path as string);
const visits = () => screen.getByRole("article", { name: "Посещения" });

beforeEach(() => {
  window.history.replaceState(null, "", "/analytics");
  sessionStorage.clear();
  mocks.posEnabled = false;
  mocks.api.mockReset().mockImplementation((path: string) => {
    if (path === "/branches") return Promise.resolve([{ id: "b1", name: "Центр" }, { id: "b2", name: "Парк" }]);
    if (path.startsWith("/analytics/summary?")) return Promise.resolve(analytics());
    return Promise.reject(new Error("Unexpected request: " + path));
  });
});

test("shows four summary KPIs without hidden optional requests", async () => {
  render(<AnalyticsPage />);
  expect(await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17")).toBeInTheDocument();
  expect(screen.getAllByRole("article")).toHaveLength(4);
  expect(paths().filter(path => path.startsWith("/analytics"))).toEqual(["/analytics/summary?period=month"]);
  expect(screen.queryByRole("tab", { name: "Продажи" })).not.toBeInTheDocument();
});

test("period and branch come from URL and persist without reloading metadata", async () => {
  window.history.replaceState(null, "", "/analytics?period=week&branchId=b1");
  render(<AnalyticsPage />);
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
  expect(paths()).toContain("/analytics/summary?period=week&branchId=b1");
  fireEvent.change(screen.getByLabelText("Период аналитики"), { target: { value: "quarter" } });
  await waitFor(() => expect(paths()).toContain("/analytics/summary?period=quarter&branchId=b1"));
  expect(window.location.search).toContain("period=quarter");
  expect(paths().filter(path => path === "/branches")).toHaveLength(1);
});

test("aborts old requests and ignores a response from an older period", async () => {
  const old = deferred<ReturnType<typeof analytics>>();
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.endsWith("period=month") ? old.promise : path.endsWith("period=week") ? Promise.resolve(analytics(23)) : base(path));
  render(<AnalyticsPage />);
  await waitFor(() => expect(paths()).toContain("/analytics/summary?period=month"));
  const signal = mocks.api.mock.calls.find(([path]) => path.endsWith("period=month"))![1].signal;
  fireEvent.change(screen.getByLabelText("Период аналитики"), { target: { value: "week" } });
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("23");
  expect(signal.aborted).toBe(true);
  await act(async () => old.resolve(analytics()));
  expect(within(visits()).getByText("23")).toBeInTheDocument();
});

test("summary failures are errors with retry, never zero metrics", async () => {
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/summary") ? Promise.reject(new Error("Нет доступа к аналитике")) : base(path));
  render(<AnalyticsPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Нет доступа к аналитике");
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
  mocks.api.mockImplementation(base);
  fireEvent.click(screen.getByRole("button", { name: "Повторить загрузку аналитики" }));
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
});

test("loading is announced, and empty periods do not invent a return rate", async () => {
  const pending = deferred<ReturnType<typeof analytics>>();
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/summary") ? pending.promise : base(path));
  render(<AnalyticsPage />);
  expect(screen.getByRole("status")).toHaveTextContent("Загружаем аналитику");
  const empty = analytics(0);
  empty.series = [];
  empty.metrics.returningShare = metric(null, null);
  await act(async () => pending.resolve(empty));
  expect(screen.getByText("За этот период посещений нет")).toBeInTheDocument();
  expect(screen.queryByText("0% активных гостей")).not.toBeInTheDocument();
});

test("provides definitions, explicit company scope and a chart data table", async () => {
  render(<AnalyticsPage />);
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
  fireEvent.click(screen.getByRole("button", { name: "Определение: Новые регистрации" }));
  expect(screen.getByText(/Созданные записи клиентов/)).toBeInTheDocument();
  expect(within(screen.getByRole("article", { name: "Новые регистрации" })).getByText("Вся компания")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Таблица посещений" }));
  expect(within(screen.getByRole("table", { name: "Посещения по дням" })).getByText("16")).toBeInTheDocument();
  expect(within(visits()).getByText("Ранее: 0")).toBeInTheDocument();
});

test("defines returning guests by a valid visit before the selected period", async () => {
  render(<AnalyticsPage />);
  await screen.findByRole("article", { name: "Вернувшиеся гости" });
  fireEvent.click(screen.getByRole("button", { name: "Определение: Вернувшиеся гости" }));
  expect(screen.getByText(/действительным визитом до начала выбранного периода/)).toBeInTheDocument();
  expect(screen.queryByText(/или в том же периоде/)).not.toBeInTheDocument();
});

test("Back navigation restores the request filters", async () => {
  render(<AnalyticsPage />);
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
  await act(async () => {
    window.history.replaceState(null, "", "/analytics?period=week&branchId=b2");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() => expect(paths()).toContain("/analytics/summary?period=week&branchId=b2"));
  expect(screen.getByLabelText("Филиал аналитики")).toHaveValue("b2");
});

test("unavailable metrics remain distinct from no data and real zero", async () => {
  const data = analytics();
  data.metrics.newRegistrations = { ...metric(null), state: "unavailable" };
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/summary") ? Promise.resolve(data) : base(path));
  render(<AnalyticsPage />);
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
  expect(within(screen.getByRole("article", { name: "Новые регистрации" })).getByText("Недоступно")).toBeInTheDocument();
});

test("bonus permissions come from capabilities and balances are current company totals", async () => {
  render(<AnalyticsPage />);
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
  fireEvent.click(screen.getByRole("tab", { name: "Бонусы и награды" }));
  expect(screen.getByRole("article", { name: "Баланс бонусов" })).toHaveTextContent("Сейчас");
  expect(paths().filter(path => path.startsWith("/analytics"))).toHaveLength(1);
});

test("a slow optional report never holds the summary or launches while hidden", async () => {
  mocks.posEnabled = true;
  const base = mocks.api.getMockImplementation()!;
  const pending = deferred<null>();
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/summary") ? Promise.resolve({ ...analytics(), capabilities: { ...analytics().capabilities, sales: true } }) : path.startsWith("/analytics/sales-summary?") ? pending.promise : base(path));
  render(<AnalyticsPage />);
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
  expect(paths()).not.toContain("/analytics/business");
  fireEvent.click(screen.getByRole("tab", { name: "Продажи" }));
  await waitFor(() => expect(paths()).toContain("/analytics/sales-summary?period=month"));
  fireEvent.click(screen.getByRole("tab", { name: "Сводка" }));
  expect(within(visits()).getByText("17")).toBeInTheDocument();
  await act(async () => pending.resolve(null));
});

test("optional report errors are isolated and retryable", async () => {
  mocks.posEnabled = true;
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/summary") ? Promise.resolve({ ...analytics(), capabilities: { ...analytics().capabilities, sales: true } }) : path.startsWith("/analytics/sales-summary?") ? Promise.reject(new Error("Отчёт недоступен")) : base(path));
  render(<AnalyticsPage />);
  await within(await screen.findByRole("article", { name: "Посещения" })).findByText("17");
  fireEvent.click(screen.getByRole("tab", { name: "Продажи" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Отчёт недоступен");
  expect(screen.getByRole("button", { name: "Повторить загрузку продаж" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Сводка" }));
  expect(within(visits()).getByText("17")).toBeInTheDocument();
});

test("audience details load only on demand with the selected scope", async () => {
  window.history.replaceState(null, "", "/analytics?period=week&branchId=b1");
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/audience?") ? Promise.resolve({
    ...analytics(), scope: { type: "branch", branchId: "b1" },
    currentSegments: { scope: "company", inactiveSince: "2026-08-16T00:00:00+05:00", frequentGuests: metric(5, null), loyalGuests: metric(2, null), atRiskGuests: metric(3, null) },
    topGuests: [{ customerId: "c1", firstName: "Алия", lastName: "С.", visits: 8 }, { customerId: "deleted", firstName: "", lastName: "", visits: 6 }],
    peakHours: [{ weekday: 1, hour: 14, visits: 9 }],
  }) : base(path));
  render(<AnalyticsPage />);
  await screen.findByRole("article", { name: "Посещения" });
  expect(paths().some(path => path.startsWith("/analytics/audience"))).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "Клиенты" }));
  expect(await screen.findByRole("link", { name: "Алия С." })).toHaveAttribute("href", "/customers/c1");
  expect(paths()).toContain("/analytics/audience?period=week&branchId=b1");
  expect(screen.getByText("Удалённый клиент")).toBeInTheDocument();
  expect(screen.getByRole("article", { name: "Частые гости" })).toHaveTextContent("Вся компания");
  expect(screen.getByText(/Самое посещаемое время: Пн, 14:00/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Результаты рассылок" })).toHaveAttribute("href", "/campaigns");
  expect(screen.getByRole("link", { name: "Результаты рекомендаций" })).toHaveAttribute("href", "/referrals");
});

test("sales carry period and branch; mixed currencies do not show fabricated money", async () => {
  mocks.posEnabled = true;
  window.history.replaceState(null, "", "/analytics?period=week&branchId=b1");
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/summary?") ? Promise.resolve({ ...analytics(), capabilities: { bonusRewards: true, bonusBalance: true, sales: true } }) : path.startsWith("/analytics/sales-summary?") ? Promise.resolve({
    ...analytics(), currency: null, unavailableReason: "mixed_currencies",
    metrics: { revenue: { ...metric(null, null), state: "unavailable" }, averageCheck: { ...metric(null, null), state: "unavailable" }, transactions: metric(12, 8, "branch") },
  }) : base(path));
  render(<AnalyticsPage />);
  await screen.findByRole("tab", { name: "Продажи" });
  fireEvent.click(screen.getByRole("tab", { name: "Продажи" }));
  expect(await screen.findByText(/Продажи в разных валютах/)).toBeInTheDocument();
  expect(paths()).toContain("/analytics/sales-summary?period=week&branchId=b1");
  expect(screen.getByRole("article", { name: "Выручка" })).toHaveTextContent("Недоступно");
  expect(paths()).not.toContain("/analytics/business");
  expect(paths()).not.toContain("/analytics/bonus-liability");
});

test("current capability restrictions hide bonus balances and sales requests", async () => {
  mocks.posEnabled = true;
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/summary?") ? Promise.resolve({ ...analytics(), capabilities: { bonusRewards: true, bonusBalance: false, sales: false } }) : base(path));
  render(<AnalyticsPage />);
  await screen.findByRole("article", { name: "Посещения" });
  fireEvent.click(screen.getByRole("tab", { name: "Бонусы и награды" }));
  expect(screen.queryByRole("article", { name: "Баланс бонусов" })).not.toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Продажи" })).not.toBeInTheDocument();
  expect(paths().filter(path => path.startsWith("/analytics"))).toHaveLength(1);
});

test("legacy historical sales and liability requests wait for their own disclosure", async () => {
  mocks.posEnabled = true;
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => {
    if (path.startsWith("/analytics/summary?")) return Promise.resolve({ ...analytics(), capabilities: { bonusRewards: true, bonusBalance: true, sales: true } });
    if (path.startsWith("/analytics/sales-summary?")) return Promise.resolve({ ...analytics(), currency: "KZT", unavailableReason: null, metrics: { revenue: metric(900), transactions: metric(3), averageCheck: metric(300) } });
    if (path === "/analytics/business") return Promise.resolve({ currency: "KZT", averageCheck: { overall: 300, participants: 320 }, ltv: { totalRevenue: 900, average: 450, median: 440, customers: 2 }, repeatPurchase: { windows: [{ days: 30, repeatPurchaseRate: 50 }], averageDaysToSecondPurchase: 12 }, branches: [] });
    if (path === "/analytics/bonus-liability") return Promise.resolve({ currency: "KZT", issued: 500, active: 300, redeemed: 180, expired: 20, liability: 200, expectedRedemptionCost: 72 });
    return base(path);
  });
  render(<AnalyticsPage />);
  fireEvent.click(await screen.findByRole("tab", { name: "Продажи" }));
  await screen.findByRole("article", { name: "Выручка" });
  expect(paths()).not.toContain("/analytics/business");
  expect(paths()).not.toContain("/analytics/bonus-liability");
  fireEvent.click(screen.getByText("История продаж и повторные покупки · вся компания"));
  expect(await screen.findByText("450 KZT")).toBeInTheDocument();
  expect(screen.getByText(/Вся компания · за всё время/)).toBeInTheDocument();
  expect(paths()).not.toContain("/analytics/bonus-liability");
  fireEvent.click(screen.getByText("Оценка обязательств по бонусам · вся компания"));
  expect(await screen.findByText("72 KZT")).toBeInTheDocument();
});

test("audience failure is local and leaving the tab aborts the request", async () => {
  const pending = deferred<null>();
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation((path: string) => path.startsWith("/analytics/audience?") ? pending.promise : base(path));
  render(<AnalyticsPage />);
  await screen.findByRole("article", { name: "Посещения" });
  fireEvent.click(screen.getByRole("tab", { name: "Клиенты" }));
  await waitFor(() => expect(paths()).toContain("/analytics/audience?period=month"));
  const signal = mocks.api.mock.calls.find(([path]) => path.startsWith("/analytics/audience?"))![1].signal;
  fireEvent.click(screen.getByRole("tab", { name: "Сводка" }));
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(null));
  expect(within(visits()).getByText("17")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
