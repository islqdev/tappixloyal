import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({
  api: (path: string, init?: RequestInit) => api(path, init),
  download: vi.fn(),
}));
vi.mock("./section-shell", () => ({
  SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { ReportsPage } from "./reports-page";

// MASTER.md, States: «Reports: schedule показывает следующую и последнюю
// отправку человеческими датами; run различает queued/processing/sent/skipped/
// failed, разрешает скачать готовый файл и повторить ошибку без показа job ID».
//
// Два требования не выполнялись, и увидеть это можно было только прочитав
// экран: nextRunAt приходил из API и не выводился нигде, а active не
// использовался в разметке — выключенное расписание выглядело работающим.
// Ни контраст, ни раскладка тут ни при чём: нужной строки просто не было.

const active = {
  id: "s1",
  name: "Клиенты за неделю",
  channel: "email",
  recipients: ["owner@par.kz"],
  frequency: "weekly",
  timezone: "Asia/Almaty",
  sendHour: 9,
  sendWeekday: 1,
  format: "csv",
  active: true,
  // 04:00 UTC — это ровно 09:00 в Asia/Almaty, то есть тот же час, что
  // объявлен в sendHour.
  nextRunAt: "2026-09-06T04:00:00Z",
  lastStatus: "sent",
};
const paused = { ...active, id: "s2", name: "Визиты за месяц", active: false, lastStatus: "failed", lastError: "Нет данных за период" };

function respond(schedules: unknown[], runs: unknown[] = []) {
  api.mockImplementation((path: string) =>
    Promise.resolve(path.startsWith("/reports/schedules") ? schedules : runs),
  );
}

const rowOf = async (name: string) =>
  (await screen.findByText(name)).closest("article") as HTMLElement;

describe("ReportsPage — расписания", () => {
  beforeEach(() => {
    api.mockReset();
  });

  test("показывает дату следующей отправки, а не только частоту", async () => {
    respond([active]);
    render(<ReportsPage />);

    const row = await rowOf("Клиенты за неделю");
    expect(within(row).getByText(/Каждую неделю в 09:00/)).toBeInTheDocument();
    expect(within(row).getByText(/Следующая отправка 6 сентября/)).toBeInTheDocument();
  });

  test("следующая отправка считается в поясе расписания, а не браузера", async () => {
    // Проверяется переданный timeZone, а не отрисованная строка. Первая версия
    // этого теста сравнивала текст с «09:00» и была пустой: машина разработчика
    // сама стоит в Asia/Almaty, поэтому строка совпадала и без timeZone.
    // Мутация (удаление timeZone) её не роняла — тест не проверял ничего.
    // Переменная TZ делу не помогает: Node на Windows её не применяет.
    const spy = vi.spyOn(Date.prototype, "toLocaleString");
    respond([active]);
    render(<ReportsPage />);
    await rowOf("Клиенты за неделю");

    const withZone = spy.mock.calls.filter(
      ([, options]) => (options as Intl.DateTimeFormatOptions | undefined)?.timeZone,
    );
    expect(withZone.length).toBeGreaterThan(0);
    for (const [, options] of withZone) {
      expect((options as Intl.DateTimeFormatOptions).timeZone).toBe("Asia/Almaty");
    }
    spy.mockRestore();
  });

  test("выключенное расписание названо выключенным, а не своим прошлым статусом", async () => {
    respond([paused]);
    render(<ReportsPage />);

    const row = await rowOf("Визиты за месяц");
    expect(within(row).getByText("Отключено")).toBeInTheDocument();
    // Прошлый статус «Ошибка» не должен подменять собой состояние расписания:
    // владелец решал бы, что отчёт сломался, тогда как он просто выключен.
    expect(within(row).queryByText("Ошибка")).not.toBeInTheDocument();
    expect(row).toHaveClass("is-paused");
  });

  test("у выключенного расписания не обещается следующая отправка", async () => {
    respond([paused]);
    render(<ReportsPage />);

    const row = await rowOf("Визиты за месяц");
    // nextRunAt приходит из API и для выключенного расписания тоже. Показать
    // его значило бы пообещать отправку, которой не будет.
    expect(within(row).queryByText(/Следующая отправка/)).not.toBeInTheDocument();
  });

  test("активное расписание показывает свой последний статус", async () => {
    respond([active]);
    render(<ReportsPage />);

    const row = await rowOf("Клиенты за неделю");
    expect(within(row).getByText("Отправлен")).toBeInTheDocument();
    expect(within(row).queryByText("Отключено")).not.toBeInTheDocument();
  });
});
