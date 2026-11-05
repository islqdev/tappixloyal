import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string) => api(path) }));
// Оболочка тянет /workspaces и /auth/me и рисует сайдбар. Здесь проверяется
// содержимое обзора, поэтому оболочка заменена на пустую рамку.
vi.mock("./section-shell", () => ({
  SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { OverviewPage, changeFrom, seriesFor } from "./overview-page";

// Обзор читает владелец, который по нему решает, работает ли программа. Проверки
// ниже про то, что цифры нельзя понять неправильно: отсутствие базы не
// превращается в «+100%», направление изменения читается словом, а спарклайн не
// рисует чужой ряд, когда своего нет.

const trend = Array.from({ length: 30 }, (_, index) => ({
  date: `2026-08-${String(index + 1).padStart(2, "0")}`,
  value: 10 + index,
  visits: 10 + index,
  customers: index % 3,
  returning: 4 + (index % 5),
  rewards: index % 2,
}));

const dashboard = {
  period: { label: "30 дней", from: "2026-08-01", to: "2026-08-30" },
  metrics: { visits: 735, customers: 30, returning: 140, rewards: 15 },
  previous: { visits: 500, customers: 30, returning: 175, rewards: 0 },
  loyalty: { repeatRate: 42.4, redemptionRate: 61.8, closeToReward: 7, averageVisits: 3.25 },
  trend,
  customers: 480,
  onboarding: { program: true, reward: true, device: true, testCustomer: true, launched: true },
};

function respond(data: unknown = dashboard) {
  api.mockImplementation((path: string) =>
    path.startsWith("/branches") ? Promise.resolve([{ id: "b1", name: "Центр" }]) : Promise.resolve(data),
  );
}

describe("changeFrom", () => {
  test("не превращает пустой прошлый период в рост", () => {
    // 15 наград против 0 — это не «+бесконечность» и не «+100%». Сравнивать
    // не с чем, и так и сказано.
    expect(changeFrom(15, 0, "наград")).toEqual({
      kind: "none",
      hint: "За прошлый период данных нет — сравнить не с чем",
    });
  });

  test("два пустых периода не выглядят как провал", () => {
    expect(changeFrom(0, 0, "посещений")).toEqual({
      kind: "none",
      hint: "За прошлый период посещений тоже не было",
    });
  });

  test("называет направление словом, а не только цветом", () => {
    expect(changeFrom(620, 500, "посещений")).toEqual({
      kind: "up",
      pill: "+24%",
      hint: "Рост к прошлому периоду",
    });
    expect(changeFrom(140, 175, "вернувшихся")).toEqual({
      kind: "down",
      pill: "−20%",
      hint: "Снижение к прошлому периоду",
    });
  });

  test("изменение, округляющееся до нуля, не показывается стрелкой", () => {
    // 502 против 500 — это +0,4%. Стрелка вверх рядом с «0%» утверждала бы
    // рост, которого на экране не видно.
    expect(changeFrom(502, 500, "посещений")).toEqual({
      kind: "flat",
      pill: "0%",
      hint: "Без изменений к прошлому периоду",
    });
  });
});

describe("seriesFor", () => {
  test("берёт ряд метрики, а не общий ряд посещений", () => {
    expect(seriesFor(trend, "rewards")?.slice(0, 4)).toEqual([0, 1, 0, 1]);
    expect(seriesFor(trend, "customers")?.slice(0, 4)).toEqual([0, 1, 2, 0]);
  });

  test("падает на null, когда API ряд не прислал", () => {
    // Ряд из нулей — это данные. Отсутствие поля — нет, и рисовать вместо него
    // плоскую линию на нуле значило бы утверждать, что наград не было.
    const legacy = trend.map(({ date, value }) => ({ date, value }));
    expect(seriesFor(legacy, "rewards")).toBeNull();
    expect(seriesFor(legacy, "visits")).not.toBeNull();
  });

  test("не рисует линию по одной точке", () => {
    expect(seriesFor([{ date: "2026-08-01", visits: 4 }], "visits")).toBeNull();
  });
});

describe("OverviewPage", () => {
  beforeEach(() => {
    api.mockReset();
    window.history.replaceState(null, "", "/");
  });

  test("keeps four actual KPIs and owner actions above collapsed details", async () => {
    respond();
    render(<OverviewPage />);
    const metrics = await screen.findByRole("region", { name: "Основные показатели" });
    expect(within(metrics).getAllByRole("article")).toHaveLength(4);
    expect(within(metrics).getAllByRole("article").map((item) => item.querySelector("small")?.textContent)).toEqual([
      "Посещения", "Новые гости", "Награды", "Вернувшиеся гости",
    ]);
    expect(screen.getByRole("link", { name: "Открыть кассу" })).toHaveAttribute("href", "/scanner");
    expect(screen.getByRole("link", { name: "Результаты рассылок" })).toHaveAttribute("href", "/campaigns");
    const attention = screen.getByRole("region", { name: "Требует внимания" });
    expect(attention).toHaveTextContent("7 клиентов близки к награде");
    expect(within(attention).getByRole("link", { name: /7 клиентов близки к награде/ })).toHaveAttribute("href", "/campaigns");
    expect(attention.compareDocumentPosition(metrics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const details = screen.getByText("Подробнее о бизнесе").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("Посещения по дням")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Подробнее о бизнесе"));
    expect(details).toHaveAttribute("open");
    expect(screen.getByRole("heading", { name: "Как клиенты возвращаются" })).toBeVisible();
  });

  test.each([null, undefined, NaN, Infinity, -1])("rejects invalid KPI %s without inventing a zero", async (visits) => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/branches" ? [] : { ...dashboard, metrics: { ...dashboard.metrics, visits } }));
    render(<OverviewPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("обзор в неизвестном формате");
    expect(screen.queryByRole("region", { name: "Основные показатели" })).not.toBeInTheDocument();
  });

  test("launch checklist requires true and marks the first incomplete step, not the completed count", async () => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/branches" ? [] : {
      ...dashboard, onboarding: { program: "true", reward: false, device: true, testCustomer: true, launched: "false" },
    }));
    render(<OverviewPage />);
    await screen.findByText("Подготовьте программу к первому гостю");
    expect(screen.getByText("2 из 5 шагов выполнено")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Бизнес и программа" })).toHaveClass("is-current");
    expect(screen.getByRole("link", { name: "QR или NFC" })).toHaveClass("is-done");
    expect(screen.getByRole("region", { name: "Основные показатели" })).toHaveTextContent("735");
  });

  test("a slower previous selection cannot overwrite the current period", async () => {
    let resolveOld!: (value: unknown) => void;
    api.mockImplementation((path: string) => path === "/branches" ? Promise.resolve([])
      : path.includes("period=30d") ? new Promise((resolve) => { resolveOld = resolve; })
      : Promise.resolve({ ...dashboard, period: { ...dashboard.period, label: "Сегодня" }, metrics: { ...dashboard.metrics, visits: 4 } }));
    render(<OverviewPage />);
    fireEvent.click(screen.getByRole("radio", { name: "Сегодня" }));
    expect(await screen.findByText("4")).toBeInTheDocument();
    await act(async () => resolveOld(dashboard));
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.queryByText("735")).not.toBeInTheDocument();
  });

  test("missing secondary metrics stay unknown while the actual KPIs remain available", async () => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/branches" ? [] : { ...dashboard, loyalty: {} }));
    render(<OverviewPage />);
    await screen.findByText("735");
    fireEvent.click(screen.getByText("Подробнее о бизнесе"));
    expect(screen.getAllByText("Нет данных")).toHaveLength(4);
  });

  test("показывает четыре KPI с пилюлями изменения и подписью направления", async () => {
    respond();
    render(<OverviewPage />);

    expect(await screen.findByText("Посещения")).toBeInTheDocument();
    expect(screen.getByText("735")).toBeInTheDocument();
    expect(screen.getByText("+47%")).toBeInTheDocument();
    expect(screen.getByText("Рост к прошлому периоду")).toBeInTheDocument();
    expect(screen.getByText("−20%")).toBeInTheDocument();
    expect(screen.getByText("Снижение к прошлому периоду")).toBeInTheDocument();
    // Награды: 15 против 0. Пилюли нет, вместо неё — объяснение.
    expect(screen.getByText("За прошлый период данных нет — сравнить не с чем")).toBeInTheDocument();
  });

  test("каждый спарклайн описан своей метрикой и своим диапазоном", async () => {
    respond();
    render(<OverviewPage />);

    // customers идёт по кругу 0,1,2 — диапазон 0…2, а не 10…39 из посещений.
    expect(
      await screen.findByRole("img", { name: /Новые гости по дням.*от 0 до 2 в день/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Посещения по дням.*от 10 до 39 в день/ })).toBeInTheDocument();
  });

  test("столбцы по дням описаны текстом для скринридера", async () => {
    respond();
    render(<OverviewPage />);

    expect(
      await screen.findByRole("img", { name: /Посещения по дням за период «30 дней»: всего 735, пик 39/ }),
    ).toBeInTheDocument();
  });

  test.each(["2026-09-30", "2026-09-30T00:00:00Z"])("keeps the calendar bucket %s on September 30 in every browser timezone", async (date) => {
    respond({
      ...dashboard,
      metrics: { ...dashboard.metrics, visits: 8 },
      trend: [
        { ...trend[0], date: "2026-09-29T00:00:00Z", visits: 2, value: 2 },
        { ...trend[1], date, visits: 6, value: 6 },
      ],
    });
    render(<OverviewPage />);

    expect(await screen.findByRole("img", { name: /Посещения по дням.*всего 8, пик 6 — 30 сент\./ })).toBeInTheDocument();
    expect(screen.getByText("Пик 6 — 30 сент.")).toBeInTheDocument();
    expect(screen.getByText("30 сент.", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("29 сент.", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("28 сент.", { exact: true })).not.toBeInTheDocument();
  });

  test.each([
    ["Asia/Almaty", "2026-10-23T00:00:00+05:00", "2026-10-25T00:00:00+05:00", "2026-10-23", "2026-10-24", "2026-10-24T00:00:00+05:00", "23.10.2026 - 24.10.2026", "24 окт."],
    ["Pacific/Kiritimati", "2026-10-23T00:00:00+14:00", "2026-10-25T00:00:00+14:00", "2026-10-23", "2026-10-24", "2026-10-24T00:00:00+14:00", "23.10.2026 - 24.10.2026", "24 окт."],
    ["Pacific/Honolulu", "2026-10-23T00:00:00-10:00", "2026-10-25T00:00:00-10:00", "2026-10-23", "2026-10-24", "2026-10-24T00:00:00-10:00", "23.10.2026 - 24.10.2026", "24 окт."],
    ["America/New_York", "2026-10-31T00:00:00-04:00", "2026-11-02T00:00:00-05:00", "2026-10-31", "2026-11-01", "2026-11-01T00:00:00-04:00", "31.10.2026 - 01.11.2026", "1 нояб."],
  ])("uses the backend's inclusive calendar dates and %s timezone for period and chart", async (timezone, from, to, fromDate, toDate, lastBucket, dates, peakDay) => {
    respond({
      ...dashboard,
      period: { label: "Период сервера", from, to, timezone, fromDate, toDate },
      metrics: { ...dashboard.metrics, visits: 8 },
      trend: [{ ...trend[0], date: from, visits: 2 }, { ...trend[1], date: lastBucket, visits: 6 }],
    });
    render(<OverviewPage />);
    expect(await screen.findByLabelText("Период показателей")).toHaveTextContent(`Период сервера · ${dates} · ${timezone}`);
    fireEvent.click(screen.getByText("Подробнее о бизнесе"));
    expect(screen.getByText(`Пик 6 — ${peakDay}`)).toBeInTheDocument();
  });

  test("does not infer dates or a company timezone from a legacy response", async () => {
    respond();
    render(<OverviewPage />);
    expect(await screen.findByLabelText("Период показателей")).toHaveTextContent("30 дней · Даты и часовой пояс недоступны");
    expect(screen.getByText("735")).toBeInTheDocument();
  });

  test("unusable optional calendar metadata does not hide valid statistics", async () => {
    respond({ ...dashboard, period: { ...dashboard.period, timezone: "Unknown/Timezone", fromDate: "2026-08-01", toDate: "2026-08-30" } });
    render(<OverviewPage />);
    expect(await screen.findByLabelText("Период показателей")).toHaveTextContent("Даты и часовой пояс недоступны");
    expect(screen.getByText("735")).toBeInTheDocument();
  });
  test("KPI посещений и сумма дневного ряда описывают один период", async () => {
    const visits = trend.reduce((sum, point) => sum + point.visits, 0);
    respond({ ...dashboard, metrics: { ...dashboard.metrics, visits } });
    render(<OverviewPage />);

    expect(await screen.findByText(String(visits))).toBeInTheDocument();
    expect(screen.getByRole("img", { name: new RegExp(`Посещения по дням.*всего ${visits}`) })).toBeInTheDocument();
  });

  test("пустой период предлагает следующее действие вместо пустого графика", async () => {
    respond({ ...dashboard, metrics: { ...dashboard.metrics, visits: 0 }, trend: trend.map((p) => ({ ...p, value: 0, visits: 0 })) });
    render(<OverviewPage />);

    expect(await screen.findByText("За этот период посещений нет")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Открыть Staff Mode/ })).toHaveAttribute("href", "/scanner");
    expect(screen.queryByText("Данные графика недоступны")).not.toBeInTheDocument();
  });

  test.each([
    ["empty", []],
    ["missing visit values", trend.map(({ date }) => ({ date }))],
    ["partial values", trend.map((point, index) => index ? point : { date: point.date })],
    ["non-finite values", trend.map((point) => ({ ...point, visits: NaN }))],
    ["negative values", trend.map((point) => ({ ...point, visits: -1 }))],
    ["invalid date", trend.map((point) => ({ ...point, date: "invalid" }))],
    ["null point", [null]],
    ["KPI mismatch", trend.map((point) => ({ ...point, visits: 0 }))],
  ])("unavailable %s series never claims zero visits", async (_name, points) => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/branches" ? [] : { ...dashboard, trend: points }));
    render(<OverviewPage />);

    expect(await screen.findByText("Данные графика недоступны")).toBeInTheDocument();
    expect(screen.getByText("735")).toBeInTheDocument();
    expect(screen.queryByText("За этот период посещений нет")).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Посещения по дням.*всего/ })).not.toBeInTheDocument();
  });

  test("empty trend is unavailable even when the KPI is zero", async () => {
    respond({ ...dashboard, metrics: { ...dashboard.metrics, visits: 0 }, trend: [] });
    render(<OverviewPage />);
    expect(await screen.findByText("Данные графика недоступны")).toBeInTheDocument();
    expect(screen.queryByText("За этот период посещений нет")).not.toBeInTheDocument();
  });

  test.each([0, 4])("today supports a single confirmed bucket with %d visits", async (visits) => {
    respond({ ...dashboard, period: { ...dashboard.period, label: "Сегодня" }, metrics: { ...dashboard.metrics, visits }, trend: [{ ...trend[0], visits, value: visits }] });
    render(<OverviewPage />);
    if (visits === 0) {
      expect(await screen.findByText("За этот период посещений нет")).toBeInTheDocument();
    } else {
      expect(await screen.findByRole("img", { name: /Посещения по дням за период «Сегодня»: всего 4/ })).toBeInTheDocument();
    }
    expect(screen.queryByText("Данные графика недоступны")).not.toBeInTheDocument();
  });

  test("legacy value-only visits still render when their total matches", async () => {
    api.mockImplementation((path: string) => Promise.resolve(path === "/branches" ? [] : { ...dashboard, trend: trend.map(({ date, value }) => ({ date, value })) }));
    render(<OverviewPage />);
    expect(await screen.findByRole("img", { name: /Посещения по дням.*всего 735/ })).toBeInTheDocument();
  });

  test("changing period and branch keeps graph and KPI on the returned selection", async () => {
    respond();
    render(<OverviewPage />);
    await screen.findByText("735");
    respond({ ...dashboard, period: { ...dashboard.period, label: "Сегодня" }, metrics: { ...dashboard.metrics, visits: 4 }, trend: [{ ...trend[0], visits: 4, value: 4 }] });
    fireEvent.click(screen.getByRole("radio", { name: "Сегодня" }));
    expect(await screen.findByRole("img", { name: /Посещения по дням за период «Сегодня»: всего 4/ })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Филиал" }), { target: { value: "b1" } });
    expect(await screen.findByRole("img", { name: /Посещения по дням за период «Сегодня»: всего 4/ })).toBeInTheDocument();
    expect(api).toHaveBeenLastCalledWith("/dashboard?period=today&branch=b1");
    expect(screen.getByText("4")).toBeInTheDocument();
  });

  test("показывает охват метрик и правильную форму слова при выборе филиала", async () => {
    respond({
      ...dashboard,
      metrics: { visits: 0, customers: 2, returning: 0, rewards: 4 },
      loyalty: { ...dashboard.loyalty, closeToReward: 0 },
    });
    render(<OverviewPage />);

    expect(await screen.findByText("1 действие")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Филиал" }), { target: { value: "b1" } });

    expect(await screen.findByText("Новые гости · вся компания")).toBeInTheDocument();
    expect(screen.getByText("Награды · вся компания")).toBeInTheDocument();
    expect(screen.getByText("Показатели всей компании")).toBeInTheDocument();
  });

  test("distinguishes period returning guests from lifetime loyalty and current reward progress", async () => {
    respond();
    render(<OverviewPage />);
    expect(await screen.findByText("Вернувшиеся гости")).toHaveAttribute("title", "Гости с действительным посещением за период и действительным визитом до начала периода в любом филиале компании.");
    fireEvent.click(screen.getByText("Подробнее о бизнесе"));
    expect(screen.getByText("Повторные клиенты · за всё время")).toBeInTheDocument();
    expect(screen.getByText("Наград использовано · за всё время")).toBeInTheDocument();
    expect(screen.getByText("Среднее визитов · за всё время")).toBeInTheDocument();
    expect(screen.getByText("Близко к награде · сейчас")).toBeInTheDocument();
  });

  test("keeps existing statistics and details visible alongside incomplete setup", async () => {
    respond({ ...dashboard, onboarding: { program: true, reward: false, device: false, testCustomer: false, launched: false } });
    render(<OverviewPage />);

    expect(await screen.findByText("Подготовьте программу к первому гостю")).toBeInTheDocument();
    expect(screen.getByText("1 из 5 шагов выполнено")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Основные показатели" })).toHaveTextContent("735");
    fireEvent.click(screen.getByText("Подробнее о бизнесе"));
    expect(screen.getByRole("heading", { name: "Посещения по дням" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Награда" })).toHaveClass("is-current");
    expect(screen.getByRole("link", { name: "Продолжить настройку" })).toHaveAttribute("href", "/loyalty");
  });

  test.each(["points", "discount"])("omits the inapplicable reward step for %s and retains statistics", async (loyaltyMode) => {
    respond({ ...dashboard, onboarding: { loyaltyMode, rewardRequired: false, program: true, reward: true, device: false, testCustomer: true, launched: false } });
    render(<OverviewPage />);
    expect(await screen.findByText("2 из 4 шагов выполнено")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Награда" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "QR или NFC" })).toHaveClass("is-current");
    expect(screen.getByRole("link", { name: "Продолжить настройку" })).toHaveAttribute("href", "/devices");
    expect(screen.getByRole("region", { name: "Основные показатели" })).toHaveTextContent("735");
  });

  test.each(["stamps", "points", "discount"])("shows statistics for a backend-confirmed launched %s program", async (loyaltyMode) => {
    respond({ ...dashboard, onboarding: { ...dashboard.onboarding, loyaltyMode, rewardRequired: loyaltyMode === "stamps" } });
    render(<OverviewPage />);
    expect(await screen.findByRole("region", { name: "Основные показатели" })).toHaveTextContent("735");
    expect(screen.queryByText("Подготовьте программу к первому гостю")).not.toBeInTheDocument();
  });

  test("keeps historical statistics when a stamp reward is disabled", async () => {
    respond({ ...dashboard, onboarding: { ...dashboard.onboarding, loyaltyMode: "stamps", rewardRequired: true, program: false, reward: false, launched: false } });
    render(<OverviewPage />);
    expect(await screen.findByText("2 из 5 шагов выполнено")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Награда" })).not.toHaveClass("is-done");
    expect(screen.getByRole("region", { name: "Основные показатели" })).toHaveTextContent("735");
  });

  test.each([
    ["Сегодня", "today"], ["7 дней", "week"], ["30 дней", "month"], ["Этот месяц", "this_month"],
  ].flatMap(([label, period]) => [[label, period, ""], [label, period, "b1"]]))("opens analytics for %s (%s), branch %s", async (label, period, branch) => {
    respond();
    render(<OverviewPage />);
    await screen.findByText("735");
    fireEvent.click(screen.getByRole("radio", { name: label }));
    fireEvent.change(screen.getByRole("combobox", { name: "Филиал" }), { target: { value: branch } });
    await screen.findByText("735");
    fireEvent.click(screen.getByText("Подробнее о бизнесе"));
    const link = screen.getByRole("link", { name: "Открыть аналитику" });
    const url = new URL(link.getAttribute("href")!, window.location.origin);
    expect(url.pathname).toBe("/analytics");
    expect(url.searchParams.get("period")).toBe(period);
    expect(url.searchParams.get("branchId")).toBe(branch || null);
    expect(url.searchParams.has("branch")).toBe(false);
  });

  test("restores overview filters from its URL when returning from analytics", async () => {
    respond();
    const { unmount } = render(<OverviewPage />);
    await screen.findByText("735");
    fireEvent.click(screen.getByRole("radio", { name: "7 дней" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Филиал" }), { target: { value: "b1" } });
    await screen.findByText("735");
    expect(new URLSearchParams(window.location.search).get("period")).toBe("7d");
    expect(new URLSearchParams(window.location.search).get("branch")).toBe("b1");
    unmount();
    api.mockClear();
    render(<OverviewPage />);
    await screen.findByText("735");
    expect(screen.getByRole("radio", { name: "7 дней" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("combobox", { name: "Филиал" })).toHaveValue("b1");
    expect(api.mock.calls.map(([path]) => path).filter((path) => path.startsWith("/dashboard"))).toEqual(["/dashboard?period=7d&branch=b1"]);
  });

  test("ошибка загрузки называет причину и даёт повтор", async () => {
    api.mockRejectedValue(new Error("Нет связи с сервером"));
    render(<OverviewPage />);

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не удалось обновить обзор")).toBeInTheDocument();
    expect(within(alert).getByText("Нет связи с сервером")).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: /Повторить/ })).toBeInTheDocument();
    expect(screen.queryByText("За этот период посещений нет")).not.toBeInTheDocument();
    respond();
    fireEvent.click(within(alert).getByRole("button", { name: /Повторить/ }));
    expect(await screen.findByRole("img", { name: /Посещения по дням.*всего 735/ })).toBeInTheDocument();
  });

  test('ответ чужой формы даёт состояние ошибки, а не падение экрана', async () => {
    // Ровно то, что случилось на стенде: панель обновилась, API остался старым
    // и вернул registrations/visitsToday вместо metrics/previous. Компонент
    // читал data.metrics.visits и ронял весь экран.
    api.mockImplementation((path: string) =>
      path.startsWith('/branches')
        ? Promise.resolve([])
        : Promise.resolve({ registrations: 5, visitsToday: 2, repeatCustomers: 1 }),
    );
    render(<OverviewPage />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Не удалось обновить обзор')).toBeInTheDocument();
    expect(within(alert).getByText(/обзор в неизвестном формате/)).toBeInTheDocument();
  });

  test('отсутствие trend не роняет экран и не рисует спарклайны', async () => {
    // trend приходит из API отдельным полем и может отсутствовать у старой
    // сборки. Метрики при этом читаются, а спарклайна просто нет — плоская
    // линия на нуле утверждала бы, что данные есть и они нулевые.
    const { trend: _omitted, ...withoutTrend } = dashboard;
    void _omitted;
    api.mockImplementation((path: string) =>
      path.startsWith('/branches') ? Promise.resolve([]) : Promise.resolve(withoutTrend),
    );
    render(<OverviewPage />);

    expect(await screen.findByText('735')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /по дням/ })).not.toBeInTheDocument();
    expect(screen.getByText("Данные графика недоступны")).toBeInTheDocument();
    expect(screen.queryByText("За этот период посещений нет")).not.toBeInTheDocument();
  });

  test('onboarding: null не роняет экран', async () => {
    // null из API перезаписал бы значение по умолчанию при простом spread.
    api.mockImplementation((path: string) =>
      path.startsWith('/branches') ? Promise.resolve([]) : Promise.resolve({ ...dashboard, onboarding: null }),
    );
    render(<OverviewPage />);

    // onboarding нет — значит «не запущено», показываются шаги, а не падение.
    expect(await screen.findByText('Подготовьте программу к первому гостю')).toBeInTheDocument();
    expect(screen.getByText('0 из 5 шагов выполнено')).toBeInTheDocument();
  });
});
