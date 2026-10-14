import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LoyaltyDemo } from "./loyalty-demo";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("standalone loyalty demo", () => {
  test("celebrates completion after QR is hidden and replays only after restart", () => {
    vi.useFakeTimers();
    const storage = vi.spyOn(Storage.prototype, "setItem");
    render(<LoyaltyDemo />);
    fireEvent.click(screen.getByRole("button", { name: "Показать QR" }));
    const add = screen.getByRole("button", { name: "Засчитать демо-визит" });
    fireEvent.click(add); fireEvent.click(add);
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByTestId("guest-confetti")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Скрыть QR" }));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByTestId("guest-confetti")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Начать заново" }));
    expect(screen.queryByTestId("guest-confetti")).toBeNull();
    fireEvent.click(add); fireEvent.click(add);
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByTestId("guest-confetti")).toBeVisible();
    expect(storage).not.toHaveBeenCalled();
  });
  test("starts at four visits with a demo disclosure and safe navigation", () => {
    render(<LoyaltyDemo />);
    expect(screen.getByRole("status")).toHaveTextContent("4 из 6");
    expect(screen.getByText(/Без регистрации и персональных данных/)).toBeVisible();
    expect(screen.getByRole("link", { name: /На главную/ })).toHaveAttribute("href", "/welcome");
    expect(screen.getByRole("button", { name: "Выдать награду" })).toBeDisabled();
    expect(screen.queryByRole("img", { name: "Демонстрационный QR-код" })).not.toBeInTheDocument();
  });

  test("shows only a fixed, non-login demo QR and can hide it", async () => {
    const user = userEvent.setup();
    render(<LoyaltyDemo />);
    const toggle = screen.getByRole("button", { name: "Показать QR" });
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("img", { name: "Демонстрационный QR-код" })).toBeVisible();
    expect(screen.getByText("TAPPIX DEMO ONLY - NOT A CUSTOMER CARD")).toBeVisible();
    expect(screen.getByText(/не подходит для входа или начислений/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Скрыть QR" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  test("adds visits individually, caps at six, redeems once and restarts", async () => {
    const user = userEvent.setup();
    render(<LoyaltyDemo />);
    const add = screen.getByRole("button", { name: "Засчитать демо-визит" });
    const redeem = screen.getByRole("button", { name: "Выдать награду" });
    await user.click(add);
    expect(screen.getByRole("status")).toHaveTextContent("5 из 6");
    expect(screen.getByLabelText("Прогресс на кассе")).toHaveTextContent("5 из 6");
    expect(redeem).toBeDisabled();
    await user.click(add);
    expect(screen.getByRole("status")).toHaveTextContent("6 из 6. Награда доступна");
    expect(add).toBeDisabled();
    expect(redeem).toBeEnabled();
    await user.click(redeem);
    expect(screen.getByRole("status")).toHaveTextContent("6 из 6. Награда выдана");
    expect(redeem).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Начать заново" }));
    expect(screen.getByRole("status")).toHaveTextContent("4 из 6");
    expect(add).toBeEnabled();
    expect(redeem).toBeDisabled();
  });

  test("resets partial progress and QR visibility; remounting starts fresh", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<LoyaltyDemo />);
    await user.click(screen.getByRole("button", { name: "Показать QR" }));
    await user.click(screen.getByRole("button", { name: "Засчитать демо-визит" }));
    await user.click(screen.getByRole("button", { name: "Начать заново" }));
    expect(screen.getByRole("button", { name: "Показать QR" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("status")).toHaveTextContent("4 из 6");
    await user.click(screen.getByRole("button", { name: "Засчитать демо-визит" }));
    unmount();
    render(<LoyaltyDemo />);
    expect(screen.getByRole("status")).toHaveTextContent("4 из 6");
  });

  test("completes without network requests or browser storage writes", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const xhr = vi.spyOn(XMLHttpRequest.prototype, "open");
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const cookie = vi.spyOn(Document.prototype, "cookie", "set");
    const user = userEvent.setup();
    render(<LoyaltyDemo />);
    await user.click(screen.getByRole("button", { name: "Показать QR" }));
    await user.click(screen.getByRole("button", { name: "Засчитать демо-визит" }));
    await user.click(screen.getByRole("button", { name: "Засчитать демо-визит" }));
    await user.click(screen.getByRole("button", { name: "Выдать награду" }));
    await user.click(screen.getByRole("button", { name: "Начать заново" }));
    expect(fetch).not.toHaveBeenCalled();
    expect(xhr).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
  });
});
