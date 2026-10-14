import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { IndustryExamples } from "./marketing-industries";

function setup(reduced = false) {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe() { this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    disconnect() {}
  });
  render(<IndustryExamples />);
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("rotates industries and pauses after manual selection", () => {
  setup();
  expect(screen.getByTestId("industry-stage")).toHaveTextContent("Кофейня");
  act(() => vi.advanceTimersByTime(4500));
  expect(screen.getByTestId("industry-stage")).toHaveTextContent("Пекарня");
  fireEvent.click(screen.getByRole("button", { name: "Салон" }));
  act(() => vi.advanceTimersByTime(9000));
  expect(screen.getByTestId("industry-stage")).toHaveTextContent("Уход в подарок");
  expect(screen.getByRole("button", { name: "Салон" })).toHaveAttribute("aria-pressed", "true");
});

test("respects reduced motion while keeping manual controls", () => {
  setup(true);
  act(() => vi.advanceTimersByTime(9000));
  expect(screen.getByTestId("industry-stage")).toHaveTextContent("Кофейня");
  fireEvent.click(screen.getByRole("button", { name: "Автомойка" }));
  expect(screen.getByTestId("industry-stage")).toHaveTextContent("Дополнительный уход");
});

test("supports explicit pause and resume", () => {
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Приостановить смену заведений" }));
  act(() => vi.advanceTimersByTime(9000));
  expect(screen.getByTestId("industry-stage")).toHaveTextContent("Кофейня");
  fireEvent.click(screen.getByRole("button", { name: "Продолжить смену заведений" }));
  act(() => vi.advanceTimersByTime(4500));
  expect(screen.getByTestId("industry-stage")).toHaveTextContent("Пекарня");
});
