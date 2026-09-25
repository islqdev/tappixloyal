import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("@/lib/api", () => ({ API_URL: "http://localhost/api/v1" }));
vi.mock("@/lib/csrf", () => ({ csrfHeaders: () => ({}) }));

import { TelegramConnect } from "./telegram-connect";

afterEach(() => vi.unstubAllGlobals());

test("hides Telegram when the bot is not configured", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { configured: false, linked: false, subscribed: false } }) }));
  await act(async () => { render(<TelegramConnect />); });
  expect(screen.queryByRole("button", { name: /Добавить карту в Telegram/ })).not.toBeInTheDocument();
});

test("requires a separate opt-in after the card is linked", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { configured: true, linked: true, subscribed: false } }) }));
  render(<TelegramConnect />);
  expect(await screen.findByText(/подтвердите согласие в боте/i)).toBeInTheDocument();
  expect(screen.queryByText(/Сообщения этого бизнеса включены/i)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отключить" })).toBeInTheDocument();
});
