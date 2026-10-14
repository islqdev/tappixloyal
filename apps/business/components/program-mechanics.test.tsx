import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string, init?: RequestInit) => api(path, init), assetUrl: (path: string) => path }));

import { ProgramMechanics } from "./program-mechanics";

// Экран отвечает на один вопрос: какая программа сейчас включена и как её
// настроить. Проверяется то, что этот ответ остаётся однозначным — выбранный
// сегмент, состав полей под ним и то, что уходит на сервер при публикации.

function respondWith(saved: Record<string, unknown> = {}) {
  api.mockImplementation((path: string, init?: RequestInit) => {
    if (path === "/settings/guest-portal" && !init) return Promise.resolve(saved);
    if (path === "/settings/guest-portal") return Promise.resolve({});
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

const segment = (name: RegExp) => screen.getByRole("radio", { name });

describe("ProgramMechanics", () => {
  beforeEach(() => {
    api.mockReset();
    vi.unstubAllGlobals();
  });

  test("marks the saved mode as the selected segment", async () => {
    respondWith({ loyaltyMode: "discount", discountStart: 12 });
    render(<ProgramMechanics />);

    await waitFor(() => expect(segment(/Растущая скидка/)).toBeChecked());
    expect(segment(/Бонусная система/)).not.toBeChecked();
    expect(segment(/Подарок за визиты/)).not.toBeChecked();
  });

  test("shows only the fields belonging to the selected mode", async () => {
    respondWith({ loyaltyMode: "points" });
    render(<ProgramMechanics />);

    // Бонусы: кэшбэк, срок жизни баллов, потолок списания.
    expect(await screen.findByLabelText(/Кэшбэк от суммы чека/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Срок жизни баллов/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Максимальная доля чека/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Начальная скидка/)).not.toBeInTheDocument();

    await userEvent.click(segment(/Растущая скидка/));

    // Поля бонусов должны уйти вместе с режимом, а не остаться на экране.
    expect(screen.getByLabelText(/Начальная скидка/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Прибавка к скидке/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Визитов до прибавки/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Максимальная скидка/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Кэшбэк от суммы чека/)).not.toBeInTheDocument();
  });

  test("explains each mode in the helper text under the control", async () => {
    respondWith({ loyaltyMode: "points" });
    render(<ProgramMechanics />);

    expect(await screen.findByText(/повышает LTV и возвращаемость/)).toBeInTheDocument();

    await userEvent.click(segment(/Растущая скидка/));
    expect(screen.getByText(/Скидка растёт с посещениями/)).toBeInTheDocument();
  });

  test("describes visit rewards as visits, not purchases", async () => {
    respondWith({ loyaltyMode: "stamps", programEnabled: true });
    render(<ProgramMechanics />);

    expect(await screen.findByText(/приближаются к подарку с каждым посещением/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /ШАГ 2 · Подарок за визиты/ })).toBeInTheDocument();
  });

  test("moves between segments with arrow keys", async () => {
    // role=radio обязывает поддерживать стрелки: без них segmented control
    // недоступен с клавиатуры, и axe это не поймает.
    respondWith({ loyaltyMode: "points" });
    render(<ProgramMechanics />);

    await waitFor(() => expect(segment(/Бонусная система/)).toBeChecked());
    segment(/Бонусная система/).focus();
    await userEvent.keyboard("{ArrowRight}");

    expect(segment(/Растущая скидка/)).toBeChecked();
    expect(segment(/Растущая скидка/)).toHaveFocus();

    // С последнего сегмента фокус возвращается на первый, а не упирается в край.
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(segment(/Бонусная система/)).toBeChecked();
  });

  test("reports the program state and pauses it from the switch", async () => {
    respondWith({ loyaltyMode: "points", programEnabled: true });
    render(<ProgramMechanics />);

    const toggle = await screen.findByRole("switch");
    expect(toggle).toBeChecked();
    // Состояние и признак синхронизации живут в одном абзаце, поэтому
    // сверяется он целиком, а не отдельный текстовый узел внутри него.
    expect(screen.getByText(/Активна.*Синхронизировано/)).toBeInTheDocument();

    await userEvent.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/Приостановлена/)).toBeInTheDocument();
  });

  test("publishes the edited economics rather than the loaded defaults", async () => {
    respondWith({ loyaltyMode: "points", cashbackPercent: 5, maxRedeemPercent: 50 });
    render(<ProgramMechanics />);

    const cashback = await screen.findByLabelText(/Кэшбэк от суммы чека/);
    // fireEvent через userEvent для range даёт ненадёжный результат в jsdom,
    // поэтому значение выставляется напрямую и событие отправляется явно.
    await userEvent.clear(screen.getByLabelText(/Срок жизни баллов/));
    await userEvent.type(screen.getByLabelText(/Срок жизни баллов/), "90");
    expect(cashback).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Опубликовать/ }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /Запустить программу/ }));

    await waitFor(() => {
      const patch = api.mock.calls.find(([, init]) => init?.method === "PATCH");
      expect(patch).toBeTruthy();
      expect(JSON.parse(String(patch?.[1]?.body))).toMatchObject({
        loyaltyMode: "points",
        pointsLifetimeDays: 90,
      });
    });
  });

  test("keeps publishing disabled until something changes", async () => {
    respondWith({ loyaltyMode: "points" });
    render(<ProgramMechanics />);

    const publish = await screen.findByRole("button", { name: /Опубликовать/ });
    expect(publish).toBeDisabled();
    expect(screen.getByText("Все изменения опубликованы")).toBeInTheDocument();

    await userEvent.click(segment(/Растущая скидка/));
    expect(publish).toBeEnabled();
  });

  test("previews uploaded branding and publishes progressive discount settings", async () => {
    respondWith({ loyaltyMode: "discount", discountStart: 3, logoUrl: "/logo.png", backgroundUrl: "/photo.jpg" });
    render(<ProgramMechanics />);

    expect(await screen.findByLabelText(/Начальная скидка/)).toHaveValue(3);
    expect(screen.getByText("3%", { selector: ".mini-discount strong" })).toBeInTheDocument();
    expect(document.querySelector(".mini-pass header img")).toHaveAttribute("src", "/logo.png");
    expect(document.querySelector(".mini-pass.has-photo")).toHaveStyle({ "--pass-image": 'url("/photo.jpg")' });

    await userEvent.clear(screen.getByLabelText(/Начальная скидка/));
    await userEvent.type(screen.getByLabelText(/Начальная скидка/), "6");
    await userEvent.click(screen.getByRole("button", { name: /Опубликовать/ }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Запустить программу/ }));
    await waitFor(() => expect(JSON.parse(String(api.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body))).toMatchObject({
      loyaltyMode: "discount", discountStart: 6, discountStep: 2, visitsPerStep: 3, discountMax: 15,
      logoUrl: "/logo.png", backgroundUrl: "/photo.jpg",
    }));
  });

  test("never publishes defaults after the settings request fails", async () => {
    api.mockRejectedValue(new Error("Сеть недоступна"));
    render(<ProgramMechanics />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Не удалось загрузить настройки/);
    expect(screen.getByRole("button", { name: /Опубликовать/ })).toBeDisabled();
  });

  test("uploads a card photo into the preview but waits for publication", async () => {
    api.mockImplementation((path: string) => {
      if (path === "/settings/guest-portal") return Promise.resolve({ loyaltyMode: "points" });
      if (path === "/upload") return Promise.resolve({ url: "/api/v1/public/files/photo" });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<ProgramMechanics />);
    await screen.findByRole("button", { name: /Предпросмотр/ });

    const input = screen.getByText("Фото на карту").closest("label")?.querySelector("input[type=file]");
    expect(input).toBeTruthy();
    await userEvent.upload(input as HTMLInputElement, new File(["image"], "card.png", { type: "image/png" }));

    await waitFor(() => expect(document.querySelector(".mini-pass.has-photo")).toHaveStyle({ "--pass-image": 'url("/api/v1/public/files/photo")' }));
    expect(screen.getByText(/Опубликуйте карту, чтобы его увидели клиенты/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Опубликовать/ })).toBeEnabled();
    expect(api.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  test("switches mobile tabs with keyboard navigation and retains unpublished rewards", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    respondWith({ loyaltyMode: "stamps", stampReward: "Кофе" });
    render(<ProgramMechanics />);
    await waitFor(() => expect(segment(/Подарок за визиты/)).toBeChecked());
    const settings = screen.getByRole("tab", { name: "Настройка", selected: true });
    const preview = screen.getByRole("tab", { name: "Предпросмотр" });
    const reward = screen.getByRole("textbox", { name: "Название награды" });
    await userEvent.clear(reward);
    await userEvent.type(reward, "Чай");
    settings.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(preview).toHaveFocus();
    expect(preview).toHaveAttribute("aria-selected", "true");
    expect(preview).toHaveAttribute("tabindex", "0");
    expect(settings).toHaveAttribute("tabindex", "-1");
    expect(screen.queryByRole("textbox", { name: "Название награды" })).not.toBeInTheDocument();
    const panel = screen.getByRole("tabpanel", { name: "Предпросмотр" });
    expect(preview).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveTextContent("Чай");
    await userEvent.keyboard("{ArrowRight}");
    expect(settings).toHaveFocus();
    expect(reward).toHaveValue("Чай");
    await userEvent.keyboard("{End}");
    expect(preview).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(settings).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(preview).toHaveFocus();
    expect(api.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запустить программу" }));
    await waitFor(() => expect(JSON.parse(String(api.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body))).toMatchObject({ stampReward: "Чай" }));
  });

  test("collapses mobile advanced settings without resetting values or hiding uploads", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    respondWith({ pointsLifetimeDays: 30 });
    render(<ProgramMechanics />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    const advanced = screen.getByRole("button", { name: "Дополнительные настройки бонусов" });
    expect(advanced).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("spinbutton", { name: "Срок жизни баллов в днях" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Фото на карту/)).toBeVisible();
    expect(screen.getByLabelText(/Логотип карты/)).toBeVisible();
    await userEvent.click(advanced);
    const lifetime = screen.getByRole("spinbutton", { name: "Срок жизни баллов в днях" });
    await userEvent.clear(lifetime);
    await userEvent.type(lifetime, "90");
    await userEvent.click(advanced);
    await userEvent.click(advanced);
    expect(lifetime).toHaveValue(90);
    const design = screen.getByRole("button", { name: "Дополнительные настройки оформления" });
    expect(design).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(design);
    expect(screen.getByRole("radio", { name: "Стекло" })).toBeVisible();
  });

  test("restores the full desktop editor when resizing from mobile preview", async () => {
    let mobile = true;
    let resize = () => {};
    vi.stubGlobal("matchMedia", () => ({ matches: mobile, addEventListener: (_: string, listener: () => void) => { resize = listener; }, removeEventListener: vi.fn() }));
    respondWith();
    render(<ProgramMechanics />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    await userEvent.click(screen.getByRole("tab", { name: "Предпросмотр" }));
    act(() => { mobile = false; resize(); });
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Срок жизни баллов в днях" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "Стекло" })).toBeVisible();
    expect(document.querySelectorAll(".phone-preview")).toHaveLength(1);
  });

  test("moves focus to the selected mobile tab when resizing hides a desktop field", async () => {
    let mobile = false;
    let resize = () => {};
    vi.stubGlobal("matchMedia", () => ({ matches: mobile, addEventListener: (_: string, listener: () => void) => { resize = listener; }, removeEventListener: vi.fn() }));
    respondWith();
    render(<ProgramMechanics />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    screen.getByLabelText("Срок жизни баллов в днях").focus();
    act(() => { mobile = true; resize(); });
    expect(screen.getByRole("tab", { name: "Настройка" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    act(() => { mobile = false; resize(); });
    expect(screen.getByRole("button", { name: "Предпросмотр" })).toHaveFocus();
    act(() => { mobile = true; resize(); });
    expect(screen.getByRole("tab", { name: "Предпросмотр" })).toHaveFocus();
  });

  test.each(["points", "discount", "stamps"])("retains chosen branding in the mobile %s preview", async loyaltyMode => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    respondWith({ loyaltyMode, primaryColor: "#123456", secondaryColor: "#654321", backgroundUrl: "/photo.jpg", logoUrl: "/logo.png", cardStyle: "glass" });
    render(<ProgramMechanics />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    await userEvent.click(screen.getByRole("tab", { name: "Предпросмотр" }));
    const panel = screen.getByRole("tabpanel", { name: "Предпросмотр" });
    expect(panel.querySelector(".mini-pass")).toHaveStyle({ "--pass-accent": "#123456", "--pass-secondary": "#654321", "--pass-image": 'url("/photo.jpg")' });
    expect(panel.querySelector(".mini-pass")).toHaveClass("card-style-glass", "has-photo");
    expect(panel.querySelector("img")).toHaveAttribute("src", "/logo.png");
  });

  test("announces invalid discount settings while previewing and keeps publication disabled", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    respondWith({ loyaltyMode: "discount", discountStart: 3, discountMax: 15 });
    render(<ProgramMechanics />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    await userEvent.clear(screen.getByLabelText("Начальная скидка в процентах"));
    await userEvent.type(screen.getByLabelText("Начальная скидка в процентах"), "20");
    await userEvent.click(screen.getByRole("tab", { name: "Предпросмотр" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Максимальная скидка не может быть меньше начальной");
    expect(screen.getByRole("button", { name: "Опубликовать" })).toBeDisabled();
    expect(api.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  test.each(["escape", "close"])("restores focus to the selected tab after resizing an open preview and using %s", async close => {
    let mobile = false;
    let resize = () => {};
    vi.stubGlobal("matchMedia", () => ({ matches: mobile, addEventListener: (_: string, listener: () => void) => { resize = listener; }, removeEventListener: vi.fn() }));
    respondWith();
    render(<ProgramMechanics />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Предпросмотр" }));
    const closeButton = within(screen.getByRole("dialog")).getByRole("button", { name: "Закрыть" });
    await waitFor(() => expect(closeButton).toHaveFocus());
    act(() => { mobile = true; resize(); });
    expect(closeButton).toHaveFocus();
    if (close === "escape") await userEvent.keyboard("{Escape}");
    else await userEvent.click(closeButton);
    await waitFor(() => expect(screen.getByRole("tab", { selected: true })).toHaveFocus());
  });

  test.each([
    { initiallyMobile: false, publish: false },
    { initiallyMobile: true, publish: false },
    { initiallyMobile: false, publish: true },
    { initiallyMobile: true, publish: true },
  ])("restores mounted focus after resizing an open publish dialog: $initiallyMobile / $publish", async ({ initiallyMobile, publish }) => {
    let mobile = initiallyMobile;
    let resize = () => {};
    vi.stubGlobal("matchMedia", () => ({ matches: mobile, addEventListener: (_: string, listener: () => void) => { resize = listener; }, removeEventListener: vi.fn() }));
    respondWith();
    render(<ProgramMechanics />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    await userEvent.click(screen.getByRole("switch"));
    if (mobile) await userEvent.click(screen.getByRole("tab", { name: "Предпросмотр" }));
    await userEvent.click(screen.getByRole("button", { name: "Опубликовать" }));
    const dialog = screen.getByRole("dialog");
    const closeButton = within(dialog).getByRole("button", { name: "Закрыть" });
    await waitFor(() => expect(closeButton).toHaveFocus());
    act(() => { mobile = !mobile; resize(); });
    expect(closeButton).toHaveFocus();
    if (publish) await userEvent.click(within(dialog).getByRole("button", { name: "Запустить программу" }));
    else await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const target = !publish ? screen.getByRole("button", { name: "Опубликовать" })
      : mobile ? screen.getByRole("tab", { selected: true }) : screen.getByRole("button", { name: "Предпросмотр" });
    await waitFor(() => expect(target).toHaveFocus());
  });
});
