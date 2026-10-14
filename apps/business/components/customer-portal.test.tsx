import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LEGAL_VERSION } from "@/lib/legal-documents";
import { JoinPortal } from "./customer-portal";

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./telegram-connect", () => ({ TelegramConnect: () => null }));
vi.mock("@/lib/csrf", () => ({ csrfHeaders: () => ({}) }));
const router = { push: vi.fn(), replace: vi.fn() };
afterEach(() => vi.unstubAllGlobals());

test("web and API enforce the same document version", () => {
  const backend = readFileSync(resolve(process.cwd(), "../api/internal/httpapi/registration_legal.go"), "utf8");
  expect(backend).toContain(`const registrationLegalVersion = "${LEGAL_VERSION}"`);
});

test("registration sends two explicit acknowledgments and the displayed document version", async () => {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>().mockImplementation(async (url) => {
    if (url.includes("/public/guest/")) return { ok: true, json: async () => ({ success: true, data: { company: "Test", slug: "test", telegramAvailable: true, portal: {} } }) };
    if (url.endsWith("/customer/me")) return { ok: false };
    return { ok: true, json: async () => ({ success: true, data: { points: 0 } }) };
  });
  vi.stubGlobal("fetch", fetch);
  render(<JoinPortal token="test-token" />);
  await userEvent.click(await screen.findByRole("button", { name: "Получить карту" }));
  const terms = screen.getByRole("checkbox", { name: /Принимаю/ });
  const consent = screen.getByRole("checkbox", { name: /Согласен/ });
  expect(terms).not.toBeChecked();
  expect(consent).not.toBeChecked();
  expect(terms).toBeRequired();
  expect(consent).toBeRequired();
  expect(screen.getByRole("link", { name: "условия использования" })).toHaveAttribute("href", "/legal/terms");
  expect(screen.getByRole("link", { name: "политике конфиденциальности" })).toHaveAttribute("href", "/legal/privacy");
  await userEvent.type(screen.getByLabelText("Имя"), "Test");
  await userEvent.type(screen.getByLabelText("Телефон"), "+77000000001");
  await userEvent.click(terms);
  await userEvent.click(consent);
  await userEvent.click(screen.getByRole("button", { name: "Получить карту" }));
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith("/customer/register"))).toBe(true));
  const [, request] = fetch.mock.calls.find(([url]) => url.endsWith("/customer/register"))!;
  expect(JSON.parse(String(request?.body))).toMatchObject({ consent: true, termsAccepted: true, legalVersion: LEGAL_VERSION });
});

test("invalid invitation provides recovery without an endless spinner", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("not found")));
  render(<JoinPortal token="invalid" />);
  expect(await screen.findByRole("heading", { name: "Не удалось открыть карту" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Войти в свою карту" })).toHaveAttribute("href", "/customer");
  expect(screen.getByRole("button", { name: "Попробовать снова" })).toBeVisible();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("server-side registration closure is visible before requesting personal data", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ success: true, data: { company: "Test", slug: "test", registrationAvailable: false, portal: {} } }) }));
  render(<JoinPortal token="closed" />);
  expect(await screen.findByRole("heading", { name: "Регистрация временно закрыта" })).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Войти в свою карту" })).toHaveAttribute("href", "/customer?company=test");
});
