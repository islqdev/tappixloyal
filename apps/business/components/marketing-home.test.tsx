import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/api", () => ({ API_URL: "http://localhost:8080/api/v1" }));

import { MarketingHome } from "./marketing-home";

describe("MarketingHome", () => {
  test("keeps the headline clear and links the footer to separate public pages", () => {
    render(<MarketingHome />);
    expect(screen.queryByTestId("hero-example-cashback")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hero-example-reward")).not.toBeInTheDocument();
    const footer = within(screen.getByRole("contentinfo"));
    for (const document of ["privacy", "terms", "consent", "cookies"]) {
      expect(footer.getAllByRole("link").some(link => link.getAttribute("href") === `/legal/${document}`)).toBe(true);
    }
    for (const path of ["features", "pricing", "guests", "help"]) {
      expect(footer.getAllByRole("link").some(link => link.getAttribute("href") === `/welcome/${path}`)).toBe(true);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  test("links the first-screen benefits to honest program terms", async () => {
    render(<MarketingHome />);
    const features = within(screen.getByRole("list", { name: "Возможности программы" }));
    expect(features.getByRole("link", { name: "Подарки за визиты" })).toHaveAttribute("href", "#program-visits");
    expect(features.getByRole("link", { name: "Скидки гостям" })).toHaveAttribute("href", "#program-discount");
    await userEvent.click(features.getByRole("link", { name: "Кешбэк бонусами" }));
    expect(screen.getByText("Например: 5% от чека 5 000 ₸ — это 250 бонусов. Не вывод денег на банковскую карту.")).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });
  test("presents the product without people photos and keeps the original screen inspectable", async () => {
    render(<MarketingHome />);
    const hero = within(screen.getByRole("region", { name: /^Tappix$/ }));
    expect(within(screen.getByTestId("product-scene")).getByRole("button", { name: "Показать QR в примере" })).toBeInTheDocument();
    expect(hero.queryByRole("img", { name: /Гость с телефоном/ })).not.toBeInTheDocument();
    expect(hero.queryByRole("img", { name: /Экран карты Tappix/ })).not.toBeInTheDocument();
    expect(hero.getByRole("link", { name: "Посмотреть карту гостя" })).toHaveAttribute("href", "#product");
    expect(document.querySelector("#product")).not.toHaveAttribute("open");
    await userEvent.click(screen.getByText("Подробнее о карте гостя", { exact: true }));
    const product = within(screen.getByRole("region", { name: "«До подарка ещё два визита»" }));
    expect(product.getByRole("img", { name: /Экран карты Tappix/ })).toBeInTheDocument();
  });
  test("translates the page, interactive examples and WhatsApp draft, preserving state", async () => {
    render(<MarketingHome />);
    await userEvent.click(screen.getByRole("button", { name: "Отметить визит в примере" }));
    await userEvent.click(screen.getByRole("button", { name: "Қаз" }));
    expect(screen.getByRole("button", { name: "Қаз" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: "Тіркелмей байқап көру" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Келу белгіленді" })).toBeDisabled();
    expect(screen.getByRole("heading", { name: "Бір нүктеден бастаңыз" })).toBeInTheDocument();
    const sales = screen.getByRole("link", { name: "WhatsApp-та қосылуды талқылау" });
    expect(new URL(sales.getAttribute("href")!).searchParams.get("text")).toContain("Сәлеметсіз бе!");
    expect(localStorage.getItem("tappix-marketing-locale")).toBe("kk");
    await userEvent.click(screen.getByRole("button", { name: "Рус" }));
    expect(screen.getByRole("button", { name: "Визит отмечен" })).toBeDisabled();
  });
  test("keeps the main journey short and offers a separate public demo", async () => {
    render(<MarketingHome />);
    expect(screen.getByRole("link", { name: "Попробовать без регистрации" })).toHaveAttribute("href", "/demo");
    const budget = screen.getByText("Сколько визитов покроют расходы?");
    expect(budget).not.toBeVisible();
    await userEvent.click(screen.getByText("Посчитать бюджет", { exact: true }));
    expect(budget).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });
  test("explains the journey and labels campaign results as an example", async () => {
    render(<MarketingHome />);
    await userEvent.click(screen.getByText("Подробнее о программе", { exact: true }));
    expect(screen.getByRole("region", { name: "Меньше ручной работы. Больше ясности." })).toBeInTheDocument();
    const journey = screen.getByRole("region", { name: "От первого сканирования до награды" });
    expect(within(journey).getAllByRole("listitem")).toHaveLength(4);
    await userEvent.click(screen.getByText("Пример результата рассылки", { exact: true }));
    const result = screen.getByRole("region", { name: "Сообщение отправлено. А гости пришли?" });
    expect(within(result).getByText("Демонстрационные данные")).toBeInTheDocument();
    expect(within(result).getByText("19")).toBeInTheDocument();
    await userEvent.click(within(result).getByRole("button", { name: "14 дней" }));
    expect(within(result).getByText("27")).toBeInTheDocument();
    expect(within(result).getByText(/не доказывает, что причиной было сообщение/)).toBeInTheDocument();
  });
  beforeEach(() => {
    localStorage.clear();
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
    expect(screen.getByRole("link", { name: "Обсудить подключение в WhatsApp" })).toHaveAttribute("href", expect.stringContaining("wa.me/77086288609"));
    expect(screen.getByRole("link", { name: "Войти" })).toHaveAttribute("href", "/login");
    expect(screen.queryByText(/7 дней бесплатно/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Иллюстративное фото/)).not.toBeInTheDocument();
    expect(screen.getByText(/показатели демонстрационные/i)).toBeInTheDocument();
  });

  test("shows only the starting price without tier cards or annual billing", () => {
    render(<MarketingHome />);
    const pricing = within(screen.getByRole("region", { name: "Начните с одной точки" }));
    expect(pricing.getByText(/^9\s*900 ₸$/)).toBeInTheDocument();
    expect(pricing.getByText("от", { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Год" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Start|Pro|Business|14\s*990|24\s*990/)).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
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
    expect(document.querySelectorAll("#faq details")).toHaveLength(3);
    expect(screen.getByRole("link", { name: "Все вопросы и ответы" })).toHaveAttribute("href", "/welcome/help#faq");
    expect(screen.queryByText("Перед первым запуском")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("Клиенту нужен Telegram?"));
    expect(screen.getByText(/Telegram можно подключить позже/)).toBeVisible();
    await userEvent.click(screen.getByText("Нужна интеграция с кассой?"));
    expect(screen.getByText(/Для базовой программы — нет/)).toBeVisible();
    expect(screen.getByText(/Срок, стоимость и ответственных согласуем/)).toBeInTheDocument();
  });

  test("switches the landing theme without changing the authenticated app theme", async () => {
    document.documentElement.dataset.theme = "light";
    render(<MarketingHome />);
    await userEvent.click(screen.getByRole("button", { name: "Включить тёмную тему" }));
    expect(screen.getByRole("button", { name: "Включить светлую тему" })).toBeInTheDocument();
    expect(localStorage.getItem("tappix-marketing-theme")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  test("does not replace the agreed public offer with API catalog tiers", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: [
      null, { id: "unlimited", name: "Unlimited" },
      { id: "starter", currency: "KZT", monthlyPrice: 10990, annualPrice: 109900 },
      { id: "growth", currency: "KZT", monthlyPrice: -1, annualPrice: 0 },
    ] }) }));
    render(<MarketingHome />);
    const pricing = within(screen.getByRole("region", { name: "Начните с одной точки" }));
    expect(pricing.getByText(/^9\s*900 ₸$/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText("Unlimited")).not.toBeInTheDocument();
  });
});
