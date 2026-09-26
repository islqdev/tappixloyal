import { render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/api", () => ({ API_URL: "http://localhost/api/v1" }));
vi.mock("@/lib/csrf", () => ({ csrfHeaders: () => ({}) }));

import { TelegramConnect } from "./telegram-connect";

afterEach(() => vi.unstubAllGlobals());

test("shows why Telegram cannot be connected when the bot is not configured", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { configured: false, linked: false, subscribed: false } }) }));
  render(<TelegramConnect />);
  expect(await screen.findByText(/бот сейчас недоступен/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Добавить карту в Telegram/ })).toBeDisabled();
});

test("offers Telegram when the bot is configured", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { configured: true, linked: false, subscribed: false } }) }));
  render(<TelegramConnect />);
  expect(await screen.findByRole("button", { name: /Добавить карту в Telegram/ })).toBeEnabled();
});

test("keeps the Telegram section visible and retries a failed status request", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error("Network error"))
    .mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { configured: true, linked: false, subscribed: false } }) });
  vi.stubGlobal("fetch", fetch);
  render(<TelegramConnect />);
  expect(await screen.findByText(/не удалось проверить подключение/i)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("button", { name: /Добавить карту в Telegram/ })).toBeEnabled();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("requires a separate opt-in after the card is linked", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { configured: true, linked: true, subscribed: false } }) }));
  render(<TelegramConnect />);
  expect(await screen.findByText(/подтвердите согласие в боте/i)).toBeInTheDocument();
  expect(screen.queryByText(/Сообщения этого бизнеса включены/i)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отключить" })).toBeInTheDocument();
});
