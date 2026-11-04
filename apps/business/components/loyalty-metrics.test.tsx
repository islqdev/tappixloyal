import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string) => api(path) }));

import { LoyaltyMetrics } from "./loyalty-metrics";

// Метрики читает владелец, который решает, оставлять ли программу. Поэтому
// проверяется не вёрстка, а то, что цифры нельзя понять неправильно: пустая
// компания не выглядит как нулевая выручка, отсутствие базы не превращается
// в «+100%», а направление изменения читается словом, а не только цветом.

const performance = {
  days: 30,
  revenue: { value: 1_240_000, previous: 1_050_000, change: 18.1 },
  retentionRate: { value: 42.5, previous: 39, change: 9 },
  activeMembers: { value: 318, previous: 290, change: 9.7 },
  memberCheck: 8600,
  guestCheck: 5200,
  checkUplift: 65.4,
  memberReceipts: 420,
  guestReceipts: 180,
  trend: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-08-${String(i + 1).padStart(2, "0")}`,
    revenue: 30000 + i * 900,
    visits: 8 + i,
  })),
  hasData: true,
};

describe("LoyaltyMetrics", () => {
  beforeEach(() => {
    api.mockReset();
  });

  test("shows the four headline metrics with their direction in words", async () => {
    api.mockResolvedValue(performance);
    render(<LoyaltyMetrics />);

    expect(await screen.findByText("Выручка от лояльности")).toBeInTheDocument();
    expect(screen.getByText("1,2 млн ₸")).toBeInTheDocument();
    expect(screen.getByText("42,5%")).toBeInTheDocument();
    expect(screen.getByText("318")).toBeInTheDocument();

    // Направление названо текстом: пользователь, не различающий цвета,
    // должен прочитать рост, а не догадаться о нём по зелёному.
    expect(screen.getByText(/\+18,1% к прошлому периоду/)).toBeInTheDocument();
  });

  test("compares the member cheque against the anonymous one", async () => {
    api.mockResolvedValue(performance);
    const { container } = render(<LoyaltyMetrics />);

    expect(await screen.findByText(/С программой/)).toBeInTheDocument();
    expect(screen.getByText("8 600 ₸")).toBeInTheDocument();
    expect(screen.getByText(/Без программы/)).toBeInTheDocument();
    expect(screen.getByText("5 200 ₸")).toBeInTheDocument();

    // Длина дорожек должна соответствовать отношению сумм, иначе картинка
    // противоречит подписям рядом с ней. Значение безразмерное — оно уходит
    // в scaleX(), и «%» здесь сломал бы трансформацию молча.
    const [member, guest] = [...container.querySelectorAll<HTMLElement>(".apple-compare i")];
    expect(member.style.getPropertyValue("--al-fill")).toBe("1.000");
    expect(guest.style.getPropertyValue("--al-fill")).toBe("0.605");
  });

  test.each([
    [{ value: 90.9, previous: 33.3, change: 173 }, "+173% к прошлому периоду"],
    [{ value: 25, previous: 50, change: -50 }, "−50% к прошлому периоду"],
    [{ value: 50, previous: 50, change: 0 }, "Без изменений"],
    [{ value: 50, previous: 0, change: null }, "Нет базы для сравнения"],
  ])("uses the backend's relative retention change without claiming percentage points: %s", async (retentionRate, label) => {
    api.mockResolvedValue({ ...performance, retentionRate });
    render(<LoyaltyMetrics />);
    const metric = (await screen.findByText("Удержание клиентов")).closest("article")!;
    expect(within(metric).getByText(label)).toBeInTheDocument();
    expect(within(metric).queryByText(/п\.п\./)).not.toBeInTheDocument();
  });

  test("says there is no baseline instead of inventing a percentage", async () => {
    // Первый месяц работы: сравнивать не с чем. «+100%» здесь было бы враньём.
    api.mockResolvedValue({
      ...performance,
      revenue: { value: 500_000, previous: 0, change: null },
      checkUplift: null,
      guestReceipts: 0,
      guestCheck: 0,
    });
    render(<LoyaltyMetrics />);

    expect(await screen.findAllByText(/Нет базы для сравнения/)).not.toHaveLength(0);
    expect(screen.getByText("нет данных")).toBeInTheDocument();
  });

  test("invites the empty company to start rather than showing zeros", async () => {
    api.mockResolvedValue({ ...performance, hasData: false, memberReceipts: 0, guestReceipts: 0 });
    render(<LoyaltyMetrics />);

    expect(await screen.findByText(/Пока нет данных за 30 дней/)).toBeInTheDocument();
    expect(screen.queryByText("Выручка от лояльности")).not.toBeInTheDocument();
  });

  test("keeps the settings screen usable when analytics fail", async () => {
    // Аналитика — не причина уронить экран, на котором настраивают программу.
    api.mockRejectedValue(new Error("Нет связи с сервером"));
    render(<LoyaltyMetrics />);

    expect(await screen.findByText("Метрики недоступны")).toBeInTheDocument();
    expect(screen.getByText("Нет связи с сервером")).toBeInTheDocument();
  });
});
