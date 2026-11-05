import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { OwnerAccessSummary } from "./owner-access-summary";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));

afterEach(() => vi.clearAllMocks());

it("shows the assigned plan, effective access status, and remaining term without claiming payment", async () => {
  vi.mocked(api).mockResolvedValue({
    plan: "Growth",
    status: "trial",
    currentPeriodEndsAt: "2026-11-10T00:00:00Z",
    remainingDays: 7,
  });

  render(<OwnerAccessSummary />);

  const summary = await screen.findByRole("region", { name: "Тариф и доступ" });
  expect(summary).toHaveTextContent("Growth");
  expect(summary).toHaveTextContent("Пробный период");
  expect(summary).toHaveTextContent("Осталось 7 дней");
  expect(summary).toHaveTextContent("10.11.2026");
  expect(summary).not.toHaveTextContent(/оплачен/i);
  expect(screen.getByRole("link", { name: "Тариф и лимиты" })).toHaveAttribute("href", "/subscription");
});

it("keeps the owner dashboard usable when access status is temporarily unavailable", async () => {
  vi.mocked(api).mockRejectedValue(new Error("private server detail"));
  render(<OwnerAccessSummary />);
  expect(await screen.findByRole("status")).toHaveTextContent("Статус доступа временно недоступен");
  expect(screen.queryByText("private server detail")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Открыть тариф" })).toHaveAttribute("href", "/subscription");
});

it("describes an expired term as ended instead of saying zero days remain", async () => {
  vi.mocked(api).mockResolvedValue({
    plan: "Start",
    status: "expired",
    currentPeriodEndsAt: "2026-08-29T00:00:00Z",
    remainingDays: 0,
  });
  render(<OwnerAccessSummary />);
  const summary = await screen.findByRole("region", { name: "Тариф и доступ" });
  expect(summary).toHaveTextContent("Срок закончился");
  expect(summary).not.toHaveTextContent("Осталось 0 дней");
});
