import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { MarketingHome } from "./marketing-home";

vi.mock("@/lib/api", () => ({ API_URL: "http://localhost:8080/api/v1" }));
beforeEach(() => { localStorage.clear(); vi.stubGlobal("fetch", vi.fn()); });
for (const [section, title] of [
  ["features", "Возможности Tappix"],
  ["pricing", "Стоимость и запуск"],
  ["guests", "Ваша карта. Всегда под рукой."],
  ["help", "Помощь и поддержка"],
] as const) {
  test(`${section} renders its own content, selected navigation and no account requests`, () => {
    render(<MarketingHome section={section} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(screen.queryByTestId("product-scene")).not.toBeInTheDocument();
    const footer = screen.getByRole("contentinfo");
    expect(footer.querySelector('[aria-current="page"]')).toHaveAttribute("href", `/welcome/${section}`);
    expect(within(footer).getByRole("link", { name: "Вход для бизнеса" })).toHaveAttribute("href", "/login");
    expect(fetch).not.toHaveBeenCalled();
  });
}
