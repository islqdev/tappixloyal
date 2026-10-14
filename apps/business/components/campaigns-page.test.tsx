import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { test, expect, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string) => api(path) }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { CampaignsPage } from "./campaigns-page";

test("does not claim revenue is shown when campaign economics are unavailable", async () => {
  api.mockImplementation((path: string) => {
    if (path === "/campaigns") return Promise.resolve([{
      id: "campaign-1", name: "Возвращаем клиентов", subject: "Новости", segment: "all", status: "sent",
      audienceCount: 1, sentCount: 1, failedCount: 0, messageCost: 15, rewardCost: 0,
      attributionWindowDays: 7, holdoutPercent: 0, createdAt: "2026-09-24T00:00:00Z",
    }]);
    if (path === "/campaign-automations") return Promise.resolve([]);
    if (path === "/campaigns/delivery-status") return Promise.resolve({ channel: "email", mode: "test", smtpReachable: true });
    if (path === "/campaigns/campaign-1/analytics") return Promise.resolve({
      name: "Возвращаем клиентов", attributionWindowDays: 7, roiAvailable: false,
      roiUnavailableReason: "Нет данных о продажах", upliftAvailable: false, upliftConfigured: false,
      delivery: { accepted: 1, delivered: 0, opened: 0, clicked: 0, openRate: 0, clickRate: 0 },
      purchases: { treatmentBuyers: 0, treatmentConversionRate: 0, treatmentRevenue: 0 },
      costs: { messages: 15, rewards: 0, total: 15 }, roi: null,
    });
    throw new Error(`Unexpected request: ${path}`);
  });

  render(<CampaignsPage />);
  expect(await screen.findByText(/Тестовый Mailpit принимает письма, но не доставляет их клиентам/)).toBeInTheDocument();
  expect(screen.getByText(/1 принято SMTP · 0 ошибок/)).toBeInTheDocument();
  await userEvent.click(await screen.findByRole("button", { name: "Результаты" }));

  expect(await screen.findByRole("region", { name: "Визиты после рассылки" })).toBeVisible();
  expect(screen.getByText("ЭКОНОМИКА ПОКА НЕДОСТУПНА")).not.toBeVisible();
  await userEvent.click(screen.getByText("Доставка, переходы и экономика"));
  expect(screen.getByText("ЭКОНОМИКА ПОКА НЕДОСТУПНА")).toBeVisible();
  expect(screen.queryByText("Показана атрибутированная выручка")).not.toBeInTheDocument();
});

test("offers Telegram only when the bot is configured", async () => {
  api.mockImplementation((path: string) => {
    if (path === "/campaigns") return Promise.resolve([]);
    if (path === "/campaign-automations") return Promise.resolve([]);
    if (path === "/campaigns/delivery-status") return Promise.resolve({ channel: "email", mode: "test", smtpReachable: true, telegramConfigured: true });
    throw new Error(`Unexpected request: ${path}`);
  });

  render(<CampaignsPage />);
  expect(await screen.findByText(/Telegram-бот подключён/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Новая рассылка" }));
  expect(screen.getByRole("option", { name: "Telegram-бот" })).not.toBeDisabled();
});
