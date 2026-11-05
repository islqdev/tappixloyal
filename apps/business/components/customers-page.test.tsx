import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
const download = vi.fn();
vi.mock("@/lib/api", () => ({
  api: (path: string, init?: RequestInit) => api(path, init),
  download: (path: string, name: string) => download(path, name),
}));
// Оболочка тянет /workspaces и /auth/me и рисует сайдбар. Здесь проверяется
// панель фильтров, поэтому оболочка заменена на пустую рамку.
vi.mock("./section-shell", () => ({
  SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { CustomersPage } from "./customers-page";

// Панель фильтров переписана: три частых контрола сверху, семь редких под
// раскрытием, применённые — пилюлями. Проверки ниже про то, что нельзя увидеть
// на скриншоте: что пилюля снимает свой фильтр и не трогает соседние, что
// счётчик считает именно скрытое, и что редкие фильтры действительно убраны
// под раскрытие, а не просто переставлены.

const customer = {
  id: "c1",
  firstName: "Айгерим",
  lastName: "Сатыбалдиева",
  phone: "+7 700 1000000",
  totalVisits: 3,
  totalPoints: 120,
  level: "bronze",
  createdAt: "2026-08-01T10:00:00Z",
  segment: "new" as const,
};

function respond(pages = 1) {
  api.mockImplementation((path: string) => {
    if (path.startsWith("/branches")) {
      return Promise.resolve([{ id: "b1", name: "Центральный" }]);
    }
    return Promise.resolve({ items: [customer], pages, total: pages });
  });
}

// Контролы подписаны текстом внутри <label>, поэтому берём их по имени.
const filter = (name: RegExp) => screen.getByRole("combobox", { name });

const customerRequests = () => api.mock.calls
  .filter(([path]) => path.startsWith("/customers?"))
  .map(([path]) => new URLSearchParams(path.split("?")[1]));

async function openSecondPage() {
  respond(3);
  const user = userEvent.setup();
  render(<CustomersPage />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Далее" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Далее" }));
  await waitFor(() => expect(screen.getByRole("region", { name: "Таблица клиентов" })).toHaveAttribute("aria-busy", "false"));
  expect(screen.getByText("2 / 3")).toBeInTheDocument();
  api.mockClear();
}

describe("CustomersPage — панель фильтров", () => {
  beforeEach(() => {
    api.mockReset();
    download.mockReset();
    // Компонент запоминает фильтры в sessionStorage и восстанавливает их при
    // монтировании. jsdom держит его на весь файл, поэтому без очистки
    // следующий тест стартует с фильтрами предыдущего — и проверка «пилюль
    // нет» проходит или падает в зависимости от порядка тестов.
    sessionStorage.clear();
    respond();
  });

  test.each([
    [/^Сегмент$/, "loyal", "segment"],
    [/^Филиал$/, "b1", "branch"],
    [/^Сортировка$/, "name:asc", "sort"],
    [/^Статус$/, "inactive", "status"],
    [/^Уровень$/, "silver", "level"],
    [/^Последний визит$/, "30d", "lastVisit"],
    [/^Награда$/, "available", "rewardState"],
    [/^День рождения$/, "month", "birthday"],
    [/^Дата вступления$/, "2026-01-01", "registeredFrom"],
    [/^Бонусов от$/, "10", "minPoints"],
  ])("фильтр %s на странице 2 отправляет только один запрос страницы 1", async (label, value, key) => {
    await openSecondPage();
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

    await waitFor(() => expect(screen.getByRole("region", { name: "Таблица клиентов" })).toHaveAttribute("aria-busy", "false"));
    expect(customerRequests().map(query => [query.get("page"), query.get(key)]))
      .toEqual([["1", key === "sort" ? "name" : value]]);
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem("tappix_customer_filters")!).page).toBe(1);
  });

  test("поиск на странице 2 сохраняет debounce и отменяет предыдущий запрос", async () => {
    await openSecondPage();
    vi.useFakeTimers();
    try {
      const input = screen.getByPlaceholderText("Имя или телефон");
      fireEvent.change(input, { target: { value: "Кл" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      fireEvent.change(input, { target: { value: "Клиент" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(299); });
      expect(customerRequests()).toHaveLength(0);

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(customerRequests().map(query => [query.get("page"), query.get("search")]))
        .toEqual([["1", "Клиент"]]);
      const signal = api.mock.calls.find(([path]) => path.startsWith("/customers?"))![1].signal as AbortSignal;
      expect(signal.aborted).toBe(false);
      await act(async () => {
        fireEvent.change(filter(/Сегмент/), { target: { value: "loyal" } });
      });
      expect(signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    [/Убрать фильтр: Сегмент:/, "Айгерим"],
    [/^Сбросить всё$/, ""],
  ])("снятие фильтра через %s на странице 2 отправляет только страницу 1", async (name, search) => {
    sessionStorage.setItem("tappix_customer_filters", JSON.stringify({ segment: "loyal", q: "Айгерим" }));
    await openSecondPage();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name }));
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });

      expect(customerRequests().map(query => [query.get("page"), query.get("segment"), query.get("search")]))
        .toEqual([["1", "", search]]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("сохранённая страница 2 не сбрасывается без изменения фильтров", async () => {
    sessionStorage.setItem("tappix_customer_filters", JSON.stringify({ page: 2, segment: "loyal", q: "Айгерим" }));
    respond(3);
    vi.useFakeTimers();
    try {
      render(<CustomersPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });

      expect(customerRequests().map(query => [query.get("page"), query.get("segment"), query.get("search")]))
        .toEqual([["2", "loyal", "Айгерим"]]);
      expect(screen.getByText("2 / 3")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test("редкие фильтры лежат под раскрытием, а частые — на виду", async () => {
    render(<CustomersPage />);
    await screen.findByRole("combobox", { name: /Сегмент/ });

    // Три частых видны сразу.
    expect(filter(/Сегмент/)).toBeVisible();
    expect(filter(/Филиал/)).toBeVisible();
    expect(filter(/Сортировка/)).toBeVisible();

    // Раскрытие закрыто, и редкие фильтры за ним.
    const more = screen.getByText("Ещё фильтры").closest("details");
    expect(more).not.toHaveAttribute("open");
    expect(within(more as HTMLElement).getByRole("combobox", { name: /Уровень/ })).toBeInTheDocument();
    expect(within(more as HTMLElement).getByRole("combobox", { name: /День рождения/ })).toBeInTheDocument();
  });

  test("окно нового клиента закрывается Escape и возвращает фокус", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    const trigger = await screen.findByRole("button", { name: "Новый клиент" });

    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Новый клиент" })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "Новый клиент" })).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  test("выбранный фильтр появляется пилюлей с человеческой подписью", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    await screen.findByRole("combobox", { name: /Сегмент/ });

    await user.selectOptions(filter(/Сегмент/), "at_risk");

    // Не «at_risk», а то, что владелец видит в списке.
    expect(await screen.findByRole("button", { name: /Убрать фильтр: Сегмент: требуют внимания/ })).toBeInTheDocument();
  });

  test("пилюля снимает свой фильтр и не трогает соседние", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    await screen.findByRole("combobox", { name: /Сегмент/ });

    await user.selectOptions(filter(/Сегмент/), "loyal");
    await user.selectOptions(filter(/Филиал/), "b1");
    expect(await screen.findByRole("button", { name: /Сегмент: лояльные/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Убрать фильтр: Сегмент: лояльные/ }));

    // Сегмент снят, филиал остался. Раньше единственным способом убрать один
    // фильтр было «Сбросить», то есть снести все.
    expect(screen.queryByRole("button", { name: /Сегмент: лояльные/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Филиал: Центральный/ })).toBeInTheDocument();
    expect(filter(/Сегмент/)).toHaveValue("");
    expect(filter(/Филиал/)).toHaveValue("b1");
  });

  test("счётчик у «Ещё фильтров» считает только скрытые фильтры", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    await screen.findByRole("combobox", { name: /Сегмент/ });
    const summary = screen.getByText("Ещё фильтры").closest("summary") as HTMLElement;

    // Сегмент виден сверху — в счётчик скрытых он входить не должен.
    await user.selectOptions(filter(/Сегмент/), "loyal");
    await screen.findByRole("button", { name: /Сегмент: лояльные/ });
    expect(within(summary).queryByText("1")).not.toBeInTheDocument();

    // Уровень лежит под раскрытием — он и есть скрытый.
    await user.selectOptions(screen.getByRole("combobox", { name: /Уровень/ }), "gold");
    expect(await within(summary).findByText("1")).toBeInTheDocument();
  });

  test("«Сбросить всё» появляется только когда есть что сбрасывать", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    await screen.findByRole("combobox", { name: /Сегмент/ });

    expect(screen.queryByRole("button", { name: "Сбросить всё" })).not.toBeInTheDocument();

    await user.selectOptions(filter(/Сегмент/), "new");
    const reset = await screen.findByRole("button", { name: "Сбросить всё" });
    await user.click(reset);

    expect(screen.queryByRole("button", { name: "Сбросить всё" })).not.toBeInTheDocument();
    expect(filter(/Сегмент/)).toHaveValue("");
  });

  test("сортировка не показывается пилюлей: снять её нельзя", async () => {
    const user = userEvent.setup();
    render(<CustomersPage />);
    await screen.findByRole("combobox", { name: /Сортировка/ });

    await user.selectOptions(filter(/Сортировка/), "name:asc");

    // Сортировка задана всегда, у неё нет состояния «не применена», поэтому
    // пилюля с крестиком означала бы действие, которого не существует.
    expect(screen.queryByRole("button", { name: /Убрать фильтр: Сортировка/ })).not.toBeInTheDocument();
  });

  test("фильтры переживают переоткрытие экрана", async () => {
    const user = userEvent.setup();
    const first = render(<CustomersPage />);
    await screen.findByRole("combobox", { name: /Сегмент/ });
    await user.selectOptions(filter(/Сегмент/), "loyal");
    await screen.findByRole("button", { name: /Сегмент: лояльные/ });
    first.unmount();

    // Владелец уходит в карточку клиента и возвращается: выборка должна
    // остаться той же, иначе фильтры пришлось бы выставлять заново.
    render(<CustomersPage />);
    expect(await screen.findByRole("button", { name: /Сегмент: лояльные/ })).toBeInTheDocument();
    expect(filter(/Сегмент/)).toHaveValue("loyal");
  });

  test("поздний ответ старого фильтра не заменяет новую выборку", async () => {
    let resolveOld!: (value: unknown) => void;
    let resolveNew!: (value: unknown) => void;
    const oldRequest = new Promise((resolve) => { resolveOld = resolve; });
    const newRequest = new Promise((resolve) => { resolveNew = resolve; });
    api.mockImplementation((path: string) => {
      if (path === "/branches") return Promise.resolve([]);
      return path.includes("segment=loyal") ? newRequest : oldRequest;
    });

    render(<CustomersPage />);
    await waitFor(() => expect(api.mock.calls.some(([path]) => path.startsWith("/customers?"))).toBe(true));
    await userEvent.selectOptions(filter(/Сегмент/), "loyal");
    await waitFor(() => expect(api.mock.calls.some(([path]) => path.includes("segment=loyal"))).toBe(true));

    await act(async () => resolveNew({ items: [{ ...customer, id: "c2", firstName: "Мадина" }], pages: 1, total: 1 }));
    expect(await screen.findAllByText(/Мадина/)).not.toHaveLength(0);
    await act(async () => resolveOld({ items: [customer], pages: 1, total: 1 }));
    expect(screen.queryByText(/Айгерим/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Мадина/)).not.toHaveLength(0);
  });
});
