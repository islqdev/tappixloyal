import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ProgramExample, PilotBudget } from "./marketing-demos";

afterEach(() => vi.useRealTimers());

describe("public program example", () => {
  test("celebrates the configured target only after adding a visit", () => {
    vi.useFakeTimers();
    render(<ProgramExample />);
    fireEvent.change(screen.getByLabelText("Визитов до награды"), { target: { value: "4" } });
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByTestId("guest-confetti")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Автомойка" }));
    fireEvent.click(screen.getByRole("button", { name: "Добавить пробный визит" }));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByTestId("guest-confetti")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Сбросить пример" }));
    expect(screen.queryByTestId("guest-confetti")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Добавить пробный визит" }));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByTestId("guest-confetti")).toBeVisible();
  });
  test("switches industries, keeps an honest preview and resets sample progress", async () => {
    render(<ProgramExample />);
    await userEvent.click(screen.getByRole("button", { name: "Салон" }));
    expect(screen.getByLabelText("Название подарка")).toHaveValue("Уход в подарок");
    await userEvent.click(screen.getByRole("button", { name: "Добавить пробный визит" }));
    expect(screen.getByRole("status")).toHaveTextContent("5 из 6");
    await userEvent.click(screen.getByRole("button", { name: "Сбросить пример" }));
    expect(screen.getByRole("status")).toHaveTextContent("4 из 6");
    expect(screen.getByText(/Не создаёт карту и не начисляет реальные бонусы/)).toBeInTheDocument();
  });

  test("reaches a reward, clamps progress when target is lowered and accepts edited text", async () => {
    render(<ProgramExample />);
    const target = screen.getByLabelText("Визитов до награды");
    await userEvent.clear(target);
    await userEvent.type(target, "3");
    expect(screen.getByRole("status")).toHaveTextContent("Награда доступна");
    expect(screen.getByRole("button", { name: "Добавить пробный визит" })).toBeDisabled();
    await userEvent.clear(screen.getByLabelText("Название подарка"));
    await userEvent.type(screen.getByLabelText("Название подарка"), "Наш десерт");
    expect(screen.getByText("Наш десерт", { selector: "strong" })).toBeInTheDocument();
  });
});

describe("pilot budget", () => {
  test("includes reward costs and rounds required extra paid visits upward", () => {
    render(<PilotBudget monthlyPrice={9990} />);
    expect(screen.getByRole("status")).toHaveTextContent("34");
    expect(screen.getByRole("heading", { name: "Сколько визитов покроют расходы?" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("34 визита");
    expect(screen.getByText(/Это не обещание новых визитов/)).toBeInTheDocument();
  });
  test("does not report free breakeven for blank, zero or invalid contribution", async () => {
    render(<PilotBudget monthlyPrice={9990} />);
    const contribution = screen.getByLabelText("Сколько остаётся с визита, ₸");
    await userEvent.clear(contribution);
    expect(screen.getByRole("status")).toHaveTextContent("Укажите сумму больше нуля");
    await userEvent.type(contribution, "0");
    expect(screen.getByRole("status")).toHaveTextContent("Укажите сумму больше нуля");
    await userEvent.clear(contribution);
    await userEvent.type(contribution, "0.001");
    expect(contribution).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Укажите сумму больше нуля");
  });
  test("uses the current monthly price even if an annual display is selected elsewhere", () => {
    const { rerender } = render(<PilotBudget monthlyPrice={9990} />);
    rerender(<PilotBudget monthlyPrice={14990} />);
    expect(screen.getByRole("status")).toHaveTextContent("42");
  });
  test("explains the calculation and rejects an empty reward budget", async () => {
    render(<PilotBudget monthlyPrice={9900} />);
    expect(screen.getByLabelText("Сколько остаётся с визита, ₸")).toHaveAccessibleDescription(/1 500.*900.*600/);
    const rewards = screen.getByLabelText("Бюджет наград в месяц, ₸");
    await userEvent.clear(rewards);
    expect(rewards).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("status")).not.toHaveTextContent("34");
    await userEvent.type(rewards, "0");
    expect(screen.getByRole("status")).toHaveTextContent("17 визитов");
  });
});
