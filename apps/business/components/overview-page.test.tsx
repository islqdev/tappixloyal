import { fireEvent, render, screen, within } from "@testing-library/react";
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
  metrics: { visits: 620, customers: 30, returning: 140, rewards: 15 },
  previous: { visits: 500, customers: 30, returning: 175, rewards: 0 },
  loyalty: { repeatRate: 42.4, redemptionRate: 61.8, closeToReward: 7, averageVisits: 3.25 },
  trend,
  customers: 480,
  onboarding: { program: true, reward: true, device: true, testCustomer: true, launched: true },
};

function respond(data = dashboard) {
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
  });

  test("показывает четыре KPI с пилюлями изменения и подписью направления", async () => {
    respond();
    render(<OverviewPage />);

    expect(await screen.findByText("Посещения")).toBeInTheDocument();
    expect(screen.getByText("620")).toBeInTheDocument();
    expect(screen.getByText("+24%")).toBeInTheDocument();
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
      await screen.findByRole("img", { name: /Новые клиенты по дням.*от 0 до 2 в день/ }),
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

    expect(await screen.findByText("Новые клиенты · вся компания")).toBeInTheDocument();
    expect(screen.getByText("Награды · вся компания")).toBeInTheDocument();
    expect(screen.getByText("Показатели всей компании")).toBeInTheDocument();
  });

  test("до запуска показывает шаги, а не метрики нулями", async () => {
    respond({ ...dashboard, onboarding: { program: true, reward: false, device: false, testCustomer: false, launched: false } });
    render(<OverviewPage />);

    expect(await screen.findByText("Подготовьте программу к первому гостю")).toBeInTheDocument();
    expect(screen.getByText("1 из 5 шагов выполнено")).toBeInTheDocument();
    expect(screen.queryByText("Посещения")).not.toBeInTheDocument();
  });

  test("ошибка загрузки называет причину и даёт повтор", async () => {
    api.mockRejectedValue(new Error("Нет связи с сервером"));
    render(<OverviewPage />);

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не удалось обновить обзор")).toBeInTheDocument();
    expect(within(alert).getByText("Нет связи с сервером")).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: /Повторить/ })).toBeInTheDocument();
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

    expect(await screen.findByText('620')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /по дням/ })).not.toBeInTheDocument();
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
