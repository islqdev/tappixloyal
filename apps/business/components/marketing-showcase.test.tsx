import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { CashierDemo, ProductHero, ProductShowcase } from "./marketing-showcase";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("program selector updates both previews and keeps demo transactions isolated", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<ProductHero />);
  await userEvent.click(screen.getByRole("button", { name: "Бонусы" }));
  expect(screen.getByRole("button", { name: "Бонусы" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getAllByText("1 250")).toHaveLength(2);
  await userEvent.click(screen.getByRole("button", { name: "Начислить 250 бонусов" }));
  expect(screen.getAllByText("1 500")).toHaveLength(2);
  expect(screen.queryByTestId("guest-confetti")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Скидка" }));
  expect(screen.getAllByText("10%")).toHaveLength(2);
  await userEvent.click(screen.getByRole("button", { name: "Применить скидку" }));
  expect(screen.getByRole("status")).toHaveTextContent("К оплате: 4 500 ₸");
  await userEvent.click(screen.getByRole("button", { name: "Визиты" }));
  expect(screen.getByRole("status")).toHaveTextContent("Ещё 2 посещения");
  expect(fetch).not.toHaveBeenCalled();
});

test("hero celebrates the sixth visit and can repeat without storing guest state", () => {
  vi.useFakeTimers();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  render(<ProductHero />);
  const visit = screen.getByRole("button", { name: "Добавить пробный визит" });
  fireEvent.click(visit);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByTestId("guest-confetti")).toBeNull();
  fireEvent.click(visit);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.getByTestId("guest-confetti")).toBeVisible();
  expect(screen.getByText("Цель достигнута!")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Повторить пример карты" }));
  expect(screen.queryByTestId("guest-confetti")).toBeNull();
  fireEvent.click(visit); fireEvent.click(visit);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.getByTestId("guest-confetti")).toBeVisible();
  expect(storage).not.toHaveBeenCalled();
});

test("shows one undistorted product screenshot and opens the separate demo", () => {
  render(<ProductShowcase />);
  expect(screen.getByRole("img", { name: /Экран карты Tappix/ })).toHaveAttribute("src", expect.stringContaining("wallet-demo.png"));
  expect(screen.getAllByRole("img")).toHaveLength(1);
  expect(screen.queryByText(/Данные вымышленные/)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Открыть пример карты" })).toHaveAttribute("href", "/demo");
});

test("hero card and phone share a reversible trial visit without API writes", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<ProductHero />);
  expect(screen.queryByText("Пример карты. Данные вымышленные.")).not.toBeInTheDocument();
  const visit = screen.getByRole("button", { name: "Добавить пробный визит" });
  await userEvent.click(visit);
  expect(screen.getByRole("status")).toHaveTextContent("Ещё 1 посещение");
  await userEvent.click(visit);
  expect(screen.getByRole("status")).toHaveTextContent("Награда доступна в примере");
  expect(visit).toBeDisabled();
  expect(screen.getAllByText("Награда доступна в примере")).toHaveLength(3);
  await userEvent.click(screen.getByRole("button", { name: "Повторить пример карты" }));
  expect(visit).toBeEnabled();
  expect(screen.getByRole("status")).toHaveTextContent("Ещё 2 посещения");
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("cashier demo confirms once and resets without sending requests", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<CashierDemo />);
  expect(screen.getByRole("status")).toHaveTextContent("4 из 6 посещений");
  await userEvent.click(screen.getByRole("button", { name: "Отметить визит в примере" }));
  expect(screen.getByRole("status")).toHaveTextContent("5 из 6 посещений");
  expect(screen.getByRole("button", { name: "Визит отмечен" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Повторить пример кассы" }));
  expect(screen.getByRole("status")).toHaveTextContent("4 из 6 посещений");
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
