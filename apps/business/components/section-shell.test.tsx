import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
const compatibility = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string) => api(path), checkApiCompatibility: () => compatibility(), logout: vi.fn() }));

import { SectionShell } from "./section-shell";
import { logout } from "@/lib/api";

function respondWith(identity: unknown, workspaces: unknown[] = []) {
  api.mockImplementation((path: string) => {
    if (path === "/session/context") return Promise.resolve({ identity, workspaces });
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

// Focus restoration is scheduled with requestAnimationFrame; wait for it to run.
const nextFrame = () =>
  new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

function renderShell() {
  return render(
    <SectionShell active="/" title="Обзор" subtitle="Сегодня">
      <p>содержимое</p>
    </SectionShell>,
  );
}

describe("SectionShell", () => {
  beforeEach(() => {
    api.mockReset();
    compatibility.mockReset();
    compatibility.mockResolvedValue("compatible");
    vi.mocked(logout).mockReset().mockResolvedValue(undefined);
    localStorage.removeItem("tappix:theme");
  });

  test("shows the person who is signed in", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();

    expect(await screen.findByText("Мадина Ким")).toBeInTheDocument();
    expect(screen.getByText("Владелец")).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith("/session/context");
    expect(api).toHaveBeenCalledTimes(1);
  });

  test.each(["company_owner", "employee"])("offers logout without opening a menu for %s", async (role) => {
    respondWith({ role, firstName: "Мадина", lastName: "Ким" });
    renderShell();
    await userEvent.click(await screen.findByRole("button", { name: "Выйти из аккаунта" }));
    expect(logout).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  test.each(["header", "workspace"])("%s logout reports failure, retries, and blocks both controls while pending", async (source) => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" }, [
      { id: "1", name: "Dentline", role: "owner", plan: "Business", current: true },
    ]);
    let reject!: (error: Error) => void;
    vi.mocked(logout).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    renderShell();
    await userEvent.click(await screen.findByRole("button", { name: /Dentline/ }));
    const header = screen.getByRole("button", { name: "Выйти из аккаунта" });
    const workspace = within(screen.getByRole("menu")).getByRole("button", { name: "Выйти" });

    act(() => {
      fireEvent.click(source === "header" ? header : workspace);
      fireEvent.click(header);
      fireEvent.click(workspace);
    });
    expect(logout).toHaveBeenCalledOnce();
    expect(header).toBeDisabled();
    expect(workspace).toBeDisabled();
    await act(async () => reject(new Error("Не удалось выйти. Повторите попытку.")));
    expect(screen.getAllByRole("alert").some(alert => alert.textContent?.includes("Не удалось выйти"))).toBe(true);
    expect(header).toBeEnabled();
    expect(workspace).toBeEnabled();
    expect(screen.getByText("Мадина Ким")).toBeInTheDocument();

    let resolve!: () => void;
    vi.mocked(logout).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await userEvent.click(header);
    expect(logout).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(header).toBeDisabled();
    await act(async () => resolve());
    expect(header).toBeDisabled();
    expect(workspace).toBeDisabled();
  });

  test("never invents an identity when the profile cannot be loaded", async () => {
    api.mockRejectedValue(new Error("сеть недоступна"));
    renderShell();

    // The header used to fall back to a hardcoded name, so every operator was
    // greeted as somebody else.
    await waitFor(() => expect(screen.getByText("Не удалось подтвердить вход")).toBeInTheDocument());
    expect(screen.queryByText("Армат")).not.toBeInTheDocument();
    expect(screen.queryByText("Владелец")).not.toBeInTheDocument();
    expect(screen.queryByText("Сотрудник")).not.toBeInTheDocument();
  });

  test("reports only the API state that was actually checked", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();

    expect(screen.getByText("Проверяем доступ…")).toBeInTheDocument();
    expect(await screen.findByText("API доступен и совместим")).toBeInTheDocument();
    expect(screen.queryByText("Система работает")).not.toBeInTheDocument();
  });

  test("warns when the panel and API contracts differ", async () => {
    compatibility.mockResolvedValue("outdated");
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();

    expect(await screen.findByText("Нужна новая версия API")).toBeInTheDocument();
    expect(screen.queryByText("API доступен и совместим")).not.toBeInTheDocument();
  });

  test("does not claim success when the compatibility check is unavailable", async () => {
    compatibility.mockResolvedValue("unavailable");
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();

    expect(await screen.findByText("API недоступен")).toBeInTheDocument();
    expect(screen.queryByText("API доступен и совместим")).not.toBeInTheDocument();
  });

  test("keeps paused POS integrations out of the navigation", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();
    expect(await screen.findByText("Мадина Ким")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Интеграции" })).not.toBeInTheDocument();
  });

  test("keeps reports, QR/NFC and the team reachable", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();
    await screen.findByText("Мадина Ким");

    expect(screen.getByRole("link", { name: "Отчёты по клиентам" })).toHaveAttribute("href", "/reports");
    expect(screen.getByRole("link", { name: "QR и NFC" })).toHaveAttribute("href", "/devices");
    expect(screen.getByRole("link", { name: "Команда" })).toHaveAttribute("href", "/employees");
  });

  test("finds the extended owner sections without exposing paused POS", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();
    await screen.findByText("Мадина Ким");
    await userEvent.click(screen.getByRole("button", { name: "Найти раздел" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Поиск раздела" }), "Онлайн-запись");
    expect(screen.getByRole("link", { name: "Онлайн-запись" })).toHaveAttribute("href", "/bookings");
    expect(screen.queryByRole("link", { name: "Интеграции" })).not.toBeInTheDocument();
  });

  test("restores and saves the dark theme choice", async () => {
    localStorage.setItem("tappix:theme", "dark");
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();

    const toggle = await screen.findByRole("button", { name: "Включить светлую тему" });
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    await userEvent.click(toggle);
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(localStorage.getItem("tappix:theme")).toBe("light");
  });

  test("keeps employees inside Staff Mode and hides owner sections", async () => {
    respondWith({ role: "employee", firstName: "Аслан", lastName: "Ким" });
    renderShell();

    expect(await screen.findByText("Аслан Ким")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Staff Mode/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Клиенты/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Настройки/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Интеграции/ })).not.toBeInTheDocument();
  });

  test("leaves focus alone when Escape is pressed and the palette is closed", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    render(
      <SectionShell active="/" title="Обзор" subtitle="Сегодня">
        <button type="button">Действие на странице</button>
      </SectionShell>,
    );

    const pageButton = await screen.findByRole("button", { name: "Действие на странице" });
    pageButton.focus();
    await userEvent.keyboard("{Escape}");

    // The shell restores focus from a requestAnimationFrame callback, so let a
    // frame pass before asserting — otherwise this passes before the move.
    await nextFrame();

    // The shell used to restore focus on every Escape, pulling it away from
    // whatever dialog the page had just closed.
    expect(document.activeElement).toBe(pageButton);
  });

  test("returns focus to the search button when the palette itself is dismissed", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" });
    renderShell();

    const trigger = await screen.findByRole("button", { name: /Найти/ });
    await userEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Быстрый переход" })).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await nextFrame();
    expect(document.activeElement).toBe(trigger);
  });

  test("translates the membership role in the workspace switcher", async () => {
    respondWith({ role: "company_owner", firstName: "Мадина", lastName: "Ким" }, [
      { id: "1", name: "Dentline", slug: "dentline", role: "owner", plan: "Business", current: true },
    ]);
    renderShell();

    await userEvent.click(await screen.findByRole("button", { name: /Dentline/ }));

    // "Владелец" also labels the signed-in person in the header, so look inside
    // the switcher rather than at the page.
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getByText("Владелец")).toBeInTheDocument();
    expect(menu.queryByText("owner")).not.toBeInTheDocument();
  });
});
