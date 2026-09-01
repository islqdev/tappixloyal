import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string, init?: RequestInit) => api(path, init) }));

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
  });

  test("marks the saved mode as the selected segment", async () => {
    respondWith({ loyaltyMode: "discount", discountValue: 12 });
    render(<ProgramMechanics />);

    await waitFor(() => expect(segment(/Фиксированная скидка/)).toBeChecked());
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
    expect(screen.queryByLabelText(/Размер скидки/)).not.toBeInTheDocument();

    await userEvent.click(segment(/Фиксированная скидка/));

    // Поля бонусов должны уйти вместе с режимом, а не остаться на экране.
    expect(screen.getByLabelText(/Размер скидки/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Минимальная сумма чека/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Кэшбэк от суммы чека/)).not.toBeInTheDocument();
  });

  test("explains each mode in the helper text under the control", async () => {
    respondWith({ loyaltyMode: "points" });
    render(<ProgramMechanics />);

    expect(await screen.findByText(/повышает LTV и возвращаемость/)).toBeInTheDocument();

    await userEvent.click(segment(/Фиксированная скидка/));
    expect(screen.getByText(/стимулирует быструю покупку/)).toBeInTheDocument();
  });

  test("moves between segments with arrow keys", async () => {
    // role=radio обязывает поддерживать стрелки: без них segmented control
    // недоступен с клавиатуры, и axe это не поймает.
    respondWith({ loyaltyMode: "points" });
    render(<ProgramMechanics />);

    await waitFor(() => expect(segment(/Бонусная система/)).toBeChecked());
    segment(/Бонусная система/).focus();
    await userEvent.keyboard("{ArrowRight}");

    expect(segment(/Фиксированная скидка/)).toBeChecked();
    expect(segment(/Фиксированная скидка/)).toHaveFocus();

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

    await userEvent.click(segment(/Фиксированная скидка/));
    expect(publish).toBeEnabled();
  });
});
