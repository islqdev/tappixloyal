import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { BusinessLogin } from "./business-login";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("keeps branded public navigation and connection available on the login screen", () => {
  render(<BusinessLogin />);
  expect(screen.getByRole("link", { name: "Tappix — на главную" })).toHaveAttribute("href", "/welcome");
  expect(screen.getByRole("link", { name: "На главную" })).toHaveAttribute("href", "/welcome");
  expect(screen.getByRole("link", { name: "Подключить Tappix" })).toHaveAttribute("href", "/welcome/pricing");
  expect(screen.getByRole("navigation", { name: "Навигация" })).toBeVisible();
});

it("keeps credentials out of the URL before client hydration", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<BusinessLogin />);
  expect(host.querySelector('input[name="password"]')?.closest("form")).toHaveAttribute("method", "post");
});

it("requests the authenticator code without advertising a development bypass", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    json: async () => ({ success: true, data: { mfaRequired: true, mfaChallenge: "test-challenge" } }),
  }));
  render(<BusinessLogin />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@example.test" } });
  fireEvent.change(screen.getByLabelText("Пароль"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(await screen.findByLabelText("Код подтверждения")).toBeVisible();
  expect(screen.getByRole("alert")).not.toHaveTextContent(/000000|локальной версии/);
  expect(replace).not.toHaveBeenCalled();
});

it("requires a fresh login after enabling MFA instead of reusing enrollment cookies", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce({ json: async () => ({ success: true, data: { mfaSetupRequired: true } }) })
    .mockResolvedValueOnce({ json: async () => ({ success: true, data: { secret: "TESTONLY", otpauthUri: "otpauth://totp/Test?secret=TESTONLY" } }) })
    .mockResolvedValueOnce({ json: async () => ({ success: true, data: { enabled: true, reauthenticationRequired: true } }) });
  vi.stubGlobal("fetch", fetch);
  render(<BusinessLogin />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@example.test" } });
  fireEvent.change(screen.getByLabelText("Пароль"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Продолжить" }));
  fireEvent.change(await screen.findByLabelText("Код из приложения"), { target: { value: "123456" } });
  expect(screen.getByLabelText("Код из приложения").closest("form")).toHaveAttribute("method", "post");
  fireEvent.click(screen.getByRole("button", { name: "Включить MFA и продолжить" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Войдите снова"));
  expect(screen.getByLabelText("Email")).toHaveValue("");
  expect(screen.getByLabelText("Пароль")).toHaveValue("");
  expect(screen.queryByLabelText("Код из приложения")).not.toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
});
