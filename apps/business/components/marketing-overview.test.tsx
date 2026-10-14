import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { MarketingOverview } from "./marketing-overview";

test("uses real theme-matched screenshots and a separate mobile chart", () => {
  const { container, rerender } = render(<MarketingOverview dark={false} />);
  expect(screen.getByRole("img")).toHaveAttribute("src", "/marketing/overview-v2/desktop-light.webp");
  expect(container.querySelector("source")).toHaveAttribute("srcset", "/marketing/overview-v2/mobile-metrics-light.webp");
  expect(screen.getByRole("link", { name: "Открыть полный обзор" })).toHaveAttribute("href", "/marketing/overview-v2/full-light.webp");
  fireEvent.click(screen.getByRole("button", { name: "График посещений" }));
  expect(container.querySelector("source")).toHaveAttribute("srcset", "/marketing/overview-v2/mobile-chart-light.webp");
  expect(screen.getByRole("button", { name: "График посещений" })).toHaveAttribute("aria-pressed", "true");
  rerender(<MarketingOverview dark />);
  expect(screen.getByRole("img")).toHaveAttribute("src", "/marketing/overview-v2/desktop-dark.webp");
  expect(container.querySelector("source")).toHaveAttribute("srcset", "/marketing/overview-v2/mobile-chart-dark.webp");
  expect(screen.getByRole("link", { name: "Открыть полный обзор" })).toHaveAttribute("href", "/marketing/overview-v2/full-dark.webp");
});
