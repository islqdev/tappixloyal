import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/api", () => ({ API_URL: "http://localhost:8080/api/v1" }));

import { MarketingHome } from "./marketing-home";

describe("MarketingHome", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("API unavailable")));
  });

  test("opens the sales WhatsApp chat with a pilot message instead of the login", () => {
    render(<MarketingHome />);

    const pilotLinks = screen.getAllByRole("link", { name: "Написать в WhatsApp" }).filter((link) => new URL(link.getAttribute("href")!).searchParams.get("text")?.includes("пилот Tappix"));
    expect(pilotLinks.length).toBeGreaterThan(1);
    for (const link of pilotLinks) {
      const url = new URL(link.getAttribute("href")!);
      expect(`${url.origin}${url.pathname}`).toBe("https://wa.me/77086288609");
      expect(url.searchParams.get("text")).toContain("пилот Tappix");
      expect(link).toHaveAttribute("target", "_blank");
    }
    expect(screen.getByRole("link", { name: "Обсудить тариф Start в WhatsApp" })).toHaveAttribute("href", expect.stringContaining("wa.me/77086288609"));
    expect(screen.getByRole("link", { name: "Войти" })).toHaveAttribute("href", "/login");
    expect(screen.queryByText(/7 дней бесплатно/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Иллюстративное фото/)).not.toBeInTheDocument();
    expect(screen.getByText(/показатели демонстрационные/i)).toBeInTheDocument();
  });

  test("shows annual prices when the billing period changes", async () => {
    render(<MarketingHome />);
    expect(screen.getByText(/9\s*990 ₸/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Год" }));

    expect(screen.getByText(/99\s*900 ₸/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Год" })).toHaveAttribute("aria-pressed", "true");
  });

  test("closes the navigation with Escape", async () => {
    render(<MarketingHome />);
    const menuButton = screen.getByRole("button", { name: "Открыть меню" });
    await userEvent.click(menuButton);
    expect(screen.getByRole("button", { name: "Закрыть меню" })).toHaveAttribute("aria-expanded", "true");

    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Открыть меню" })).toHaveAttribute("aria-expanded", "false");
  });

  test("answers the main questions about the basic pilot", async () => {
    render(<MarketingHome />);
    await userEvent.click(screen.getByText("Клиенту нужен Telegram?"));
    expect(screen.getByText(/Telegram можно подключить позже/)).toBeVisible();
    await userEvent.click(screen.getByText("Нужна интеграция с кассой?"));
    expect(screen.getByText(/Для базовой программы — нет/)).toBeVisible();
    expect(screen.getByText(/Срок, стоимость и ответственных согласуем/)).toBeInTheDocument();
  });
});
