import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string, init?: RequestInit) => api(path, init), assetUrl: (path: string) => path }));
vi.mock("./section-shell", () => ({
  SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { MVPSettingsPage } from "./mvp-settings-page";

// Экран показывает результат сохранения одной плашкой. До этой правки плашка
// была зелёной с галочкой всегда, а компонент клал в неё и успехи, и ошибки:
// «Не удалось выполнить операцию» выглядело как выполненная операция. Ошибка,
// оформленная как успех, хуже и просто ошибки, и отсутствия сообщения — поэтому
// проверяется не текст, а то, чем плашка себя объявляет.

const company = { name: "Кофейня «Пар»", phone: "", email: "", address: "" };
const guest = {};
const subscription = { plan: "Growth", status: "active", tier: "pro" };

function respondOk() {
  api.mockImplementation((path: string) => {
    if (path.startsWith("/modules")) return Promise.resolve([]);
    if (path.startsWith("/subscription")) return Promise.resolve(subscription);
    if (path.startsWith("/settings/guest-portal")) return Promise.resolve(guest);
    return Promise.resolve(company);
  });
}

describe("MVPSettingsPage — плашка результата", () => {
  beforeEach(() => {
    api.mockReset();
  });

  test("ошибка загрузки объявлена как ошибка, а не как успех", async () => {
    api.mockRejectedValue(new Error("Не удалось выполнить операцию."));
    render(<MVPSettingsPage />);

    // role=alert, а не status: неудачу скринридер должен получить сразу.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Не удалось выполнить операцию.");
    expect(alert).toHaveClass("is-error");
    expect(alert).toHaveAttribute("aria-live", "assertive");
    // Плашка не должна одновременно заявлять об успехе.
    expect(alert).not.toHaveClass("is-ok");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("успешное сохранение объявлено как успех", async () => {
    const user = userEvent.setup();
    respondOk();
    render(<MVPSettingsPage />);
    await screen.findByDisplayValue("Кофейня «Пар»");

    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Настройки компании сохранены");
    expect(status).toHaveClass("is-ok");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("неудачное сохранение не выдаётся за успешное", async () => {
    const user = userEvent.setup();
    respondOk();
    render(<MVPSettingsPage />);
    await screen.findByDisplayValue("Кофейня «Пар»");

    // Загрузка прошла, а запись — нет: именно этот случай и красился зелёным.
    api.mockRejectedValueOnce(new Error("Нет связи с сервером"));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Нет связи с сервером");
    expect(alert).toHaveClass("is-error");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("не перезаписывает карту значениями по умолчанию при ошибке загрузки", async () => {
    api.mockImplementation((path: string) => path === "/settings/guest-portal"
      ? Promise.reject(new Error("Карта недоступна"))
      : Promise.resolve(path === "/modules" ? [] : path === "/subscription" ? subscription : company));
    render(<MVPSettingsPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Карта недоступна");
    expect(screen.getByRole("button", { name: "Сохранить Guest Portal" })).toBeDisabled();
    expect(api.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });
});
