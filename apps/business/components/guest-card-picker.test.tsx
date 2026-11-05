import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { sessionFetch } from "@/lib/session-fetch";
import { GuestCardPicker } from "./guest-card-picker";

vi.mock("@/lib/session-fetch", () => ({ sessionFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ API_URL: "/api/v1" }));

const first = { id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Кофейня Лист", slug: "list", points: 100, visits: 4 };
const second = { id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", company: "Пекарня Тесто", slug: "testo", points: 250, visits: 2 };
const reply = (cards = [first, second], verified = true) => Response.json({ success: true, data: { cards, verified } });
const open = () => fireEvent.click(screen.getByRole("button", { name: "Мои карты" }));

beforeEach(() => { vi.mocked(sessionFetch).mockReset(); });
afterEach(() => { vi.useRealTimers(); });

test("shows a visible wallet command and independent card links, highlighting the selected one", async () => {
  vi.mocked(sessionFetch).mockResolvedValue(reply());
  render(<GuestCardPicker current={second.id} />);
  expect(screen.getByRole("button", { name: "Мои карты" })).toHaveTextContent("Мои карты");
  open();
  const link = await screen.findByRole("link", { name: /Пекарня Тесто/ });
  expect(link).toHaveAttribute("href", `/customer?card=${second.id}`);
  expect(link).toHaveAttribute("aria-current", "page");
  expect(link).toHaveTextContent("250");
  expect(screen.getByRole("link", { name: /Кофейня Лист/ })).toHaveAttribute("href", `/customer?card=${first.id}`);
  expect(sessionFetch).toHaveBeenCalledWith("/api/v1", "/customer/cards", expect.objectContaining({ signal: expect.any(AbortSignal) }), "guest");
});

test("filters cards by business name without changing selected card or balances", async () => {
  vi.mocked(sessionFetch).mockResolvedValue(reply());
  render(<GuestCardPicker current={first.id} />);
  open();
  await screen.findByRole("link", { name: /Пекарня Тесто/ });
  fireEvent.change(screen.getByRole("searchbox", { name: "Найти заведение" }), { target: { value: " ТЕСТО " } });
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByRole("link")).toHaveTextContent("250");
  expect(screen.getByRole("link")).not.toHaveAttribute("aria-current");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Неизвестное" } });
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.getByText("Заведение не найдено")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Очистить поиск" }));
  expect(screen.getAllByRole("link")).toHaveLength(2);
});

test("shows failure and can retry instead of inventing an empty wallet", async () => {
  vi.mocked(sessionFetch).mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(reply());
  render(<GuestCardPicker current={first.id} />);
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить карты");
  expect(screen.queryByText("Доступных карт пока нет")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findAllByRole("link")).toHaveLength(2);
});

test("rejects malformed balances without a render exception or invented totals", async () => {
  vi.mocked(sessionFetch).mockResolvedValue(Response.json({ success: true, data: { verified: true, cards: [{ ...first, points: null }] } }));
  render(<GuestCardPicker current={first.id} />);
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить карты");
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("distinguishes an empty wallet and unverified single-card access", async () => {
  vi.mocked(sessionFetch).mockResolvedValue(reply([], false));
  render(<GuestCardPicker current={first.id} />);
  open();
  expect(await screen.findByText("Доступных карт пока нет")).toBeVisible();
  expect(screen.getByText(/подтверждённый Telegram или email/)).toBeVisible();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("aborts on close and ignores an earlier result after reopening", async () => {
  let resolveFirst!: (response: Response) => void;
  vi.mocked(sessionFetch).mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; })).mockResolvedValueOnce(reply([second]));
  render(<GuestCardPicker current={first.id} />);
  open();
  const signal = vi.mocked(sessionFetch).mock.calls[0][2]?.signal;
  fireEvent.click(screen.getByRole("button", { name: "Закрыть мои карты" }));
  expect(signal?.aborted).toBe(true);
  open();
  await screen.findByRole("link", { name: /Пекарня Тесто/ });
  await act(async () => resolveFirst(reply([first])));
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByRole("link")).toHaveTextContent(second.company);
});

test("unmount cancels the in-flight request", () => {
  vi.mocked(sessionFetch).mockImplementation(() => new Promise(() => {}));
  const view = render(<GuestCardPicker current={first.id} />);
  open();
  const signal = vi.mocked(sessionFetch).mock.calls[0][2]?.signal;
  view.unmount();
  expect(signal?.aborted).toBe(true);
});

test("a stalled response times out with retry instead of loading forever", async () => {
  vi.useFakeTimers();
  vi.mocked(sessionFetch).mockImplementation((_base, _path, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
  render(<GuestCardPicker current={first.id} />);
  open();
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(screen.getByRole("alert")).toHaveTextContent("Не удалось загрузить карты");
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Повторить" })).toBeEnabled();
});

test("the deadline also releases the UI while a shared refresh ignores cancellation", async () => {
  vi.useFakeTimers();
  vi.mocked(sessionFetch).mockImplementation(() => new Promise(() => {}));
  render(<GuestCardPicker current={first.id} />);
  open();
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(screen.getByRole("alert")).toHaveTextContent("Не удалось загрузить карты");
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});
