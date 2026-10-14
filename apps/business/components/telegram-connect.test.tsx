import { render, screen, waitFor } from "@testing-library/react";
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

test("rechecks an unavailable bot without linking or unlinking the card", async () => {
  let resolve!: (value: unknown) => void;
  const fetch = vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{configured:false,linked:false,subscribed:false}})})
    .mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
  vi.stubGlobal("fetch",fetch);
  render(<TelegramConnect/>);
  const retry=await screen.findByRole("button",{name:"Проверить доступность Telegram"});
  await userEvent.click(retry);
  expect(retry).toBeDisabled();
  resolve({ok:true,json:async()=>({success:true,data:{configured:true,linked:false,subscribed:false}})});
  await waitFor(()=>expect(screen.getByRole("button",{name:/Добавить карту в Telegram/})).toBeEnabled());
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.every(([,init])=>init.method==="GET")).toBe(true);
});

test("link failure is recoverable without exposing provider details or removing the browser card", async () => {
  const fetch=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{configured:true,linked:false,subscribed:false}})})
    .mockRejectedValueOnce(new Error("private provider detail"))
    .mockResolvedValueOnce({ok:false,json:async()=>({success:false,error:{message:"private provider detail"}})});
  vi.stubGlobal("fetch",fetch);
  render(<TelegramConnect/>);
  const connect=await screen.findByRole("button",{name:/Добавить карту в Telegram/});
  await waitFor(()=>expect(connect).toBeEnabled());
  await userEvent.click(connect);
  expect(await screen.findByRole("alert")).toHaveTextContent(/Повторите попытку/);
  expect(screen.queryByText(/private provider detail/)).not.toBeInTheDocument();
  expect(screen.getByText(/Карта продолжит работать в браузере/)).toBeVisible();
  expect(connect).toBeEnabled();
  await userEvent.click(connect);
  await waitFor(()=>expect(connect).toBeEnabled());
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls.map(([,init])=>init.method)).toEqual(["GET","POST","POST"]);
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

test("an unavailable linked bot never disconnects automatically, including on focus", async () => {
  const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({success:true,data:{configured:false,linked:true,subscribed:false}})});
  vi.stubGlobal("fetch",fetch);
  render(<TelegramConnect/>);
  expect(await screen.findByText("Telegram подключён")).toBeVisible();
  expect(screen.getByText(/Отключать Telegram для этого не нужно/)).toBeVisible();
  window.dispatchEvent(new Event("focus"));
  await waitFor(()=>expect(screen.getByRole("button",{name:"Проверить доступность Telegram"})).toBeEnabled());
  expect(fetch.mock.calls.every(([,init])=>init.method==="GET")).toBe(true);
});
