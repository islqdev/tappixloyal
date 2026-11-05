import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NotificationsPage } from "./notifications-page";
import { SubscriptionPage } from "./subscription-page";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api, API_URL: "/api/v1" }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("./subscription-capacity", () => ({ SubscriptionCapacity: () => null }));

beforeEach(() => {
  api.mockReset();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => ({ success: true, data: [] }) }));
});
afterEach(() => vi.unstubAllGlobals());

it("does not show an empty mailbox until the delayed response confirms it", async () => {
  let finish!: (value: unknown) => void;
  api.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<NotificationsPage />);
  expect(screen.getByRole("status", { name: "Загружаем письма" })).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByText("Писем пока нет")).not.toBeInTheDocument();
  await act(async () => finish([]));
  expect(await screen.findByText("Писем пока нет")).toBeVisible();
  expect(screen.queryByRole("status", { name: "Загружаем письма" })).not.toBeInTheDocument();
});

it("shows a mailbox error separately and retries without inventing an empty result", async () => {
  api.mockRejectedValueOnce(new Error("Нет связи")).mockResolvedValueOnce([]);
  render(<NotificationsPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Нет связи");
  expect(screen.queryByText("Писем пока нет")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Повторить загрузку" }));
  expect(await screen.findByText("Писем пока нет")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("shows subscription placeholders until both required responses arrive", async () => {
  let finish!: (value: unknown) => void;
  api.mockImplementation(path => path === "/modules" ? Promise.resolve([]) : new Promise(resolve => { finish = resolve; }));
  render(<SubscriptionPage />);
  expect(screen.getByRole("status", { name: "Загружаем подписку" })).toBeVisible();
  expect(screen.queryByText("Текущий тариф")).not.toBeInTheDocument();
  await act(async () => finish({ plan: "Start", status: "active", amount: 7990, currency: "KZT" }));
  expect(await screen.findByText("Текущий тариф")).toBeVisible();
  expect(screen.queryByRole("status", { name: "Загружаем подписку" })).not.toBeInTheDocument();
});

it("lets a failed subscription request be retried", async () => {
  api.mockRejectedValueOnce(new Error("Нет связи")).mockResolvedValueOnce([]);
  render(<SubscriptionPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Нет связи");
  api.mockImplementation(path => Promise.resolve(path === "/modules" ? [] : { plan: "Start", status: "active", amount: 7990, currency: "KZT" }));
  fireEvent.click(screen.getByRole("button", { name: "Повторить загрузку" }));
  expect(await screen.findByText("Текущий тариф")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
