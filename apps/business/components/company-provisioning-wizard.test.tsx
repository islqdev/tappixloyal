import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CompanyProvisioningWizard } from "./company-provisioning-wizard";

const plans = [
  {
    code: "starter", name: "Start", monthlyPrice: 9990, currency: "KZT", status: "active",
    entitlements: {
      customers: { enabled: true, limit: 500 }, staff: { enabled: true, limit: 2 },
      smart_links: { enabled: true, limit: 2 }, messages_monthly: { enabled: false, limit: 0 },
    },
  },
  {
    code: "growth", name: "Growth", monthlyPrice: 14990, currency: "KZT", status: "active",
    entitlements: {
      customers: { enabled: true, limit: 5000 }, staff: { enabled: true, limit: 10 },
      smart_links: { enabled: true, limit: 20 }, messages_monthly: { enabled: true, limit: 2000 },
    },
  },
  {
    code: "pro", name: "Business", monthlyPrice: 24990, currency: "KZT", status: "active",
    entitlements: {
      customers: { enabled: true, limit: 50000 }, staff: { enabled: true, limit: 50 },
      smart_links: { enabled: true, limit: 200 }, messages_monthly: { enabled: true, limit: 20000 },
    },
  },
];
const limitFields = ["customerLimit", "staffLimit", "smartLinkLimit", "messageLimit"];

function setup(catalog: typeof plans = plans) {
  const request = vi.fn(async (path: string, _init?: RequestInit) => {
    if (path === "/admin/plans") return catalog;
    if (path === "/admin/companies/provision") return { companyId: "new-company" };
    throw new Error(`Unexpected request: ${path}`);
  });
  const onCreated = vi.fn();
  render(<CompanyProvisioningWizard request={request} onClose={vi.fn()} onCreated={onCreated} />);
  return { user: userEvent.setup(), request, onCreated };
}

async function goToPlans(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Название *"), "Trial cafe");
  await user.type(screen.getByLabelText(/^(Slug|Адрес страницы) \*$/), "trial-cafe");
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.type(screen.getByLabelText("Имя *"), "Owner");
  await user.type(screen.getByLabelText("Email *"), "owner@example.test");
  await user.type(screen.getByLabelText("Временный пароль *"), "fixture-password-only");
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
}

async function goToReview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
}

function submittedSubscription(request: ReturnType<typeof setup>["request"]) {
  const submission = request.mock.calls.find(([path]) => path === "/admin/companies/provision");
  expect(submission).toBeDefined();
  return JSON.parse(submission![1]!.body as string).subscription;
}

describe("CompanyProvisioningWizard", () => {
  it("defaults to seven days and sends that duration when creating a company", async () => {
    const { user, request } = setup();
    await goToPlans(user);
    expect(screen.getByLabelText("Пробный период, дней")).toHaveValue(7);
    await goToReview(user);
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(submittedSubscription(request)).toMatchObject({ status: "trial", trialDays: 7, startDate: "" });
  });

  it.each(plans.slice(1))("inherits the $name catalog limits without sending manual values", async plan => {
    const { user, request, onCreated } = setup();
    await goToPlans(user);
    await user.click(screen.getByRole("button", { name: new RegExp(`^${plan.name}`) }));
    await goToReview(user);
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ companyId: "new-company" }));
    const subscription = submittedSubscription(request);
    expect(subscription.plan).toBe(plan.code);
    for (const field of limitFields) expect(subscription).not.toHaveProperty(field);
    expect(screen.getByText(`Клиенты: ${plan.entitlements.customers.limit.toLocaleString("ru-RU").replace(/\s/g, " ")}`)).toBeVisible();
    expect(screen.getByText(`Сотрудники: ${plan.entitlements.staff.limit}`)).toBeVisible();
    expect(screen.getByText(`NFC/QR-точки: ${plan.entitlements.smart_links.limit}`)).toBeVisible();
    expect(screen.getByText(`Сообщения в месяц: ${plan.entitlements.messages_monthly.limit.toLocaleString("ru-RU").replace(/\s/g, " ")}`)).toBeVisible();
  });

  it("sends individual limits only after the administrator explicitly enables them", async () => {
    const { user, request } = setup();
    await goToPlans(user);
    await user.click(screen.getByRole("button", { name: /^Growth/ }));
    expect(screen.queryByLabelText("Лимит клиентов")).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Индивидуальные лимиты" }));
    await user.type(screen.getByLabelText("Лимит клиентов"), "7000");
    await user.type(screen.getByLabelText("Лимит сотрудников"), "15");
    await user.type(screen.getByLabelText("Лимит NFC/QR-точек"), "25");
    await user.type(screen.getByLabelText("Сообщений в месяц"), "3000");
    await goToReview(user);
    expect(screen.getByText("Клиенты: 7 000")).toBeVisible();
    expect(screen.getByText("Сотрудники: 15")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));
    expect(submittedSubscription(request)).toMatchObject({
      plan: "growth", customerLimit: 7000, staffLimit: 15, smartLinkLimit: 25, messageLimit: 3000,
    });
  });

  it("keeps blank individual limits inherited and sends an explicit zero message limit", async () => {
    const { user, request } = setup();
    await goToPlans(user);
    await user.click(screen.getByRole("button", { name: /^Growth/ }));
    await user.click(screen.getByRole("checkbox", { name: "Индивидуальные лимиты" }));
    await user.type(screen.getByLabelText("Лимит клиентов"), "7000");
    await user.type(screen.getByLabelText("Сообщений в месяц"), "0");
    await goToReview(user);
    expect(screen.getByText("Сотрудники: 10")).toBeVisible();
    expect(screen.getByText("Сообщения в месяц: 0")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));
    const subscription = submittedSubscription(request);
    expect(subscription.customerLimit).toBe(7000);
    expect(subscription.messageLimit).toBe(0);
    expect(subscription).not.toHaveProperty("staffLimit");
    expect(subscription).not.toHaveProperty("smartLinkLimit");
  });

  it("restores catalog limits when individual limits are turned off", async () => {
    const { user, request } = setup();
    await goToPlans(user);
    await user.click(screen.getByRole("checkbox", { name: "Индивидуальные лимиты" }));
    await user.type(screen.getByLabelText("Лимит клиентов"), "750");
    await user.click(screen.getByRole("checkbox", { name: "Индивидуальные лимиты" }));
    await user.click(screen.getByRole("button", { name: /^Business/ }));
    await goToReview(user);
    expect(screen.getByText("Клиенты: 50 000")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));
    for (const field of limitFields) expect(submittedSubscription(request)).not.toHaveProperty(field);
  });

  it("shows each plan's limits and actual catalog currency", async () => {
    const { user } = setup([{ ...plans[1], currency: "USD", monthlyPrice: 49.5 }]);
    await goToPlans(user);
    const plan = screen.getByRole("button", { name: /^Growth/ });
    expect(plan).toHaveAttribute("aria-pressed", "true");
    expect(within(plan).getByText("49,5 USD")).toBeVisible();
    expect(within(plan).getByText("Клиенты: 5 000")).toBeVisible();
    expect(within(plan).getByText("Сотрудники: 10")).toBeVisible();
    expect(within(plan).getByText("NFC/QR-точки: 20")).toBeVisible();
    expect(within(plan).getByText("Сообщения в месяц: 2 000")).toBeVisible();
    await goToReview(user);
    expect(screen.getByText("49,5 USD в месяц")).toBeVisible();
  });

  it.each(["failure", "empty", "inactive"])("blocks provisioning for a %s catalog and allows retry", async state => {
    const request = vi.fn();
    if (state === "failure") request.mockRejectedValueOnce(new Error("Catalog unavailable"));
    else request.mockResolvedValueOnce(state === "empty" ? [] : [{ ...plans[0], status: "archived" }]);
    request.mockResolvedValueOnce(plans);
    request.mockResolvedValueOnce({ companyId: "new-company" });
    render(<CompanyProvisioningWizard request={request} onClose={vi.fn()} onCreated={vi.fn()} />);
    const user = userEvent.setup();
    await goToPlans(user);

    expect(screen.getByRole("button", { name: "Продолжить" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(state === "failure" ? "Не удалось загрузить тарифы" : "Нет доступных тарифов");
    fireEvent.submit(screen.getByRole("heading", { name: "Тариф и лимиты" }).closest("form")!);
    expect(screen.getByRole("heading", { name: "Тариф и лимиты" })).toBeVisible();
    expect(request.mock.calls.some(([path]) => path === "/admin/companies/provision")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Повторить загрузку" }));
    await screen.findByRole("button", { name: /^Growth/ });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Growth/ }));
    await goToReview(user);
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));
    expect(submittedSubscription(request).plan).toBe("growth");
  });

  it("waits for the catalog before allowing the plan step to continue", async () => {
    let finish!: (value: typeof plans) => void;
    const request = vi.fn(() => new Promise<typeof plans>(resolve => { finish = resolve; }));
    render(<CompanyProvisioningWizard request={request} onClose={vi.fn()} onCreated={vi.fn()} />);
    await goToPlans(userEvent.setup());
    expect(screen.getByRole("button", { name: "Продолжить" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Загружаем тарифы");
    await act(async () => finish(plans));
    expect(screen.getByRole("button", { name: "Продолжить" })).toBeEnabled();
  });

  it("omits trial days for an active subscription and confirms the default monthly period", async () => {
    const { user, request } = setup();
    await goToPlans(user);
    await user.selectOptions(screen.getByLabelText("Статус"), "active");
    expect(screen.queryByLabelText("Пробный период, дней")).not.toBeInTheDocument();
    await goToReview(user);
    expect(screen.getByText("Активная подписка · 1 месяц")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));
    expect(submittedSubscription(request)).toMatchObject({ status: "active", endDate: "" });
    expect(submittedSubscription(request)).not.toHaveProperty("trialDays");
  });

  it("preserves an explicit active period end date in the summary and request", async () => {
    const { user, request } = setup();
    await goToPlans(user);
    await user.selectOptions(screen.getByLabelText("Статус"), "active");
    fireEvent.change(screen.getByLabelText("Дата окончания"), { target: { value: "2026-12-01" } });
    await goToReview(user);
    expect(screen.getByText("Активная подписка · до 2026-12-01")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Создать компанию" }));
    expect(submittedSubscription(request).endDate).toBe("2026-12-01");
    expect(submittedSubscription(request)).not.toHaveProperty("trialDays");
  });
});
