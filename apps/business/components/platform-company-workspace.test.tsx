import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PlatformCompanyWorkspace } from "./platform-company-workspace";

const overview = {
  company: {
    id: "one",
    name: "Кофейня",
    slug: "coffee",
    status: "blocked",
    createdAt: "2026-09-01T00:00:00Z",
  },
  owners: [
    {
      id: "owner",
      name: "Владелец",
      email: "owner@example.test",
      status: "active",
    },
  ],
  subscription: {
    planCode: "start",
    status: "active",
    amount: 9900,
    currency: "KZT",
    billingPeriod: "monthly",
    currentPeriodEndsAt: "2026-11-01T00:00:00Z",
  },
  setup: { programConfigured: true, hasVisit: true },
  metrics: { guests: 30, staff: 2, branches: 3, visitsToday: 7 },
  capacity: [
    { code: "customers", enabled: true, limit: 1000, used: 30, remaining: 970, state: "available", source: "plan", overrideEndsAt: null },
    { code: "staff", enabled: true, limit: 10, used: 2, remaining: 8, state: "available", source: "plan", overrideEndsAt: null },
    { code: "branches", enabled: true, limit: 3, used: 3, remaining: 0, state: "exhausted", source: "plan", overrideEndsAt: null },
  ],
  recentVisits: [
    {
      id: "visit",
      customerName: "Гость",
      branch: "Центр",
      points: 10,
      createdAt: "2026-10-01T10:00:00Z",
    },
  ],
  supportRequests: [
    {
      id: "request",
      subject: "Помогите с картой",
      message: "Не получается настроить награду",
      status: "open",
      createdAt: "2026-10-01T10:00:00Z",
    },
  ],
  audit: [
    {
      id: "audit",
      actorName: "Администратор",
      action: "company.status.changed",
      reason: "По обращению владельца",
      createdAt: "2026-10-01T10:00:00Z",
    },
  ],
  campaigns: [
    {
      id: "campaign",
      name: "Новый напиток",
      channel: "telegram",
      status: "sent",
      recipients: 30,
      sentRecipients: 25,
      uniqueVisitors: 7,
      visits: 10,
      failedRecipients: 5,
      windowDays: 7,
    },
  ],
  asOf: "2026-10-01T10:00:00Z",
  emailTransport: "external",
};
it("shows company contacts, funnel, support and reasoned audit in one workspace", async () => {
  const request = vi.fn().mockResolvedValue(overview);
  render(
    <PlatformCompanyWorkspace
      companyId="one"
      request={request}
      version={0}
      onBack={vi.fn()}
      onManage={vi.fn()}
    />,
  );
  await screen.findByText("owner@example.test");
  expect(
    screen.getByRole("link", { name: "owner@example.test" }),
  ).toHaveAttribute("href", "mailto:owner@example.test");
  expect(screen.getByText("Помогите с картой")).toBeInTheDocument();
  expect(
    screen.getByText("Причина: По обращению владельца"),
  ).toBeInTheDocument();
  expect(screen.getByText("Гостей пришло за 7 дней")).toBeInTheDocument();
  expect(screen.getByText(/не доказанный эффект/)).toBeInTheDocument();
  expect(screen.getByText("филиала").parentElement).toHaveTextContent("3филиала");
  expect(screen.getByRole("region", { name: "Тариф и лимиты компании" })).toHaveTextContent("Гости30 из 1 000");
  expect(screen.getByRole("region", { name: "Тариф и лимиты компании" })).toHaveTextContent("Филиалы3 из 3Лимит исчерпан");
  expect(screen.getByText("Последний визит: 1 окт. 2026 г., 15:00")).toBeInTheDocument();
  expect(screen.getByText("Причина блокировки: По обращению владельца")).toBeInTheDocument();
  request.mockResolvedValue({ items: [], total: 0 });
  fireEvent.click(
    within(
      screen.getByRole("navigation", { name: "Разделы компании" }),
    ).getByText("Гости"),
  );
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      expect.stringMatching(/companyId=one/),
      expect.anything(),
    ),
  );
  expect(
    screen.queryByRole("combobox", { name: "Компания" }),
  ).not.toBeInTheDocument();
});

it("hides email delivery numbers on a test transport", async () => {
  const request = vi
    .fn()
    .mockResolvedValue({
      ...overview,
      emailTransport: "test",
      campaigns: [{ ...overview.campaigns[0], channel: "email" }],
    });
  render(
    <PlatformCompanyWorkspace
      companyId="one"
      request={request}
      version={0}
      onBack={vi.fn()}
      onManage={vi.fn()}
    />,
  );
  expect(
    await screen.findByText(/Реальная доставка email не подтверждена/),
  ).toBeInTheDocument();
  expect(screen.queryByText("Принято SMTP")).not.toBeInTheDocument();
});

it("shows an explicit error and retries instead of an empty company", async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(overview);
  render(
    <PlatformCompanyWorkspace
      companyId="one"
      request={request}
      version={0}
      onBack={vi.fn()}
      onManage={vi.fn()}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Не удалось загрузить карточку",
  );
  fireEvent.click(screen.getByText("Повторить"));
  expect(await screen.findByText("owner@example.test")).toBeInTheDocument();
});
