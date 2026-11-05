import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const company = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Тестовая кофейня",
  slug: "test-coffee",
  status: "active",
  customers: 48,
  plan: "Start",
};
const other = {
  ...company,
  id: "33333333-3333-4333-8333-333333333333",
  name: "Тестовый салон",
  slug: "test-salon",
};
const metrics = {
  companies: 2,
  guests: 48,
  staff: 3,
  visits: 17,
  visitors: 12,
  registrations: 4,
  returning: 8,
  rewards: 2,
};

test("platform owner inspects companies, people and visits without changing guest data", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().addCookies([
    {
      name: "tappix_platform_access",
      value: "test-only",
      url: testInfo.project.use.baseURL!,
    },
  ]);
  let failing = false;
  const reads: string[] = [];
  const writes: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    if (route.request().method() !== "GET") writes.push(path);
    reads.push(url.search);
    if (path === "/admin/attention") {
      await route.fulfill({
        json: {
          success: true,
          data: {
            items: [
              {
                ...company,
                ownerName: "Владелец",
                ownerEmail: "owner@example.test",
                reasons: ["subscription_expiring"],
              },
            ],
            total: 1,
            offset: 0,
            limit: 25,
          },
        },
      });
      return;
    }
    if (path === `/admin/companies/${company.id}/overview`) {
      await route.fulfill({
        json: {
          success: true,
          data: {
            company: { ...company, createdAt: "2026-09-01T00:00:00Z" },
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
              currentPeriodEndsAt: "2026-10-05T00:00:00Z",
            },
            setup: { programConfigured: true, hasVisit: true },
            metrics: { guests: 48, staff: 3, branches: 1, visitsToday: 17 },
            capacity: [
              {
                code: "customers",
                enabled: true,
                limit: 500,
                used: 48,
                remaining: 452,
                state: "available",
                source: "plan",
                overrideEndsAt: null,
              },
            ],
            recentVisits: [
              {
                id: "v",
                customerName: "Гость Тестовый",
                branch: "Центр",
                points: 10,
                createdAt: "2026-10-01T06:00:00Z",
              },
            ],
            supportRequests: [
              {
                id: "s",
                subject: "Настройка карты",
                message: "Помогите с наградой",
                status: "open",
                createdAt: "2026-10-01T06:00:00Z",
              },
            ],
            audit: [
              {
                id: "a",
                actorName: "Администратор",
                action: "platform.company.status_changed",
                reason: "По запросу владельца",
                createdAt: "2026-10-01T06:00:00Z",
              },
            ],
            campaigns: [
              {
                id: "c",
                name: "Новый напиток",
                channel: "telegram",
                status: "sent",
                recipients: 30,
                sentRecipients: 25,
                failedRecipients: 5,
                uniqueVisitors: 7,
                visits: 9,
                windowDays: 7,
              },
            ],
            asOf: "2026-10-01T06:00:00Z",
            emailTransport: "test",
          },
        },
      });
      return;
    }
    if (path === "/admin/activity") {
      if (failing) {
        await route.fulfill({
          status: 500,
          json: { success: false, error: { message: "Database error" } },
        });
        return;
      }
      const days = url.searchParams.get("period") === "7d" ? 7 : 1;
      await route.fulfill({
        json: {
          success: true,
          data: {
            asOf: "2026-10-01T06:00:00Z",
            timezone: "Asia/Almaty",
            from: "2026-09-30T19:00:00Z",
            toExclusive: "2026-10-01T19:00:00Z",
            metrics,
            companies: [
              { ...company, ...metrics },
              {
                ...other,
                ...metrics,
                visits: 0,
                visitors: 0,
                registrations: 0,
                rewards: 0,
              },
            ],
            series: Array.from({ length: days }, (_, i) => ({
              date: `2026-10-${String(i + 1).padStart(2, "0")}`,
              visits: i === 0 ? 17 : 0,
            })),
          },
        },
      });
      return;
    }
    if (path === "/admin/directory") {
      const kind = url.searchParams.get("kind");
      const offset = Number(url.searchParams.get("offset") || 0);
      await route.fulfill({
        json: {
          success: true,
          data: {
            total: kind === "guests" ? 26 : 1,
            limit: 25,
            offset,
            items: [
              {
                id: "22222222-2222-4222-8222-222222222222",
                companyId: company.id,
                company: company.name,
                firstName: kind === "staff" ? "Сотрудник" : "Гость",
                lastName: "Тестовый",
                phone: kind === "guests" ? "+77000000000" : undefined,
                email: kind === "staff" ? "staff@example.test" : undefined,
                role: "employee",
                status: "active",
                points: 100,
                visits: 7,
                lastVisitAt: "2026-10-01T06:00:00Z",
                createdAt: "2026-10-01T06:00:00Z",
                branch: "Центр",
              },
            ],
          },
        },
      });
      return;
    }
    const data: Record<string, unknown> = {
      "/admin/dashboard": {
        companies: 2,
        customers: 48,
        activeSubscriptions: 2,
        monthlyRevenue: 19800,
      },
      "/admin/companies": [company, other],
      "/admin/plans": [
        {
          code: "start",
          name: "Start",
          monthlyPrice: 9900,
          currency: "KZT",
          status: "active",
        },
      ],
      "/admin/support-sessions": [],
      "/audit": [],
    };
    await route.fulfill({ json: { success: true, data: data[path] ?? {} } });
  });
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: "Обзор", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Состояние платформы", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("table").getByText(company.name)).toBeVisible();
  await page
    .getByRole("navigation", { name: "Данные платформы" })
    .getByRole("button", { name: "Статистика", exact: true })
    .click();
  await expect(
    page.getByRole("img", { name: "Всего 17 посещений за период" }),
  ).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page
    .getByRole("combobox", { name: "Период", exact: true })
    .selectOption("7d");
  await expect
    .poll(() => reads.some((query) => query.includes("period=7d")))
    .toBeTruthy();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await page.screenshot({
    path: testInfo.outputPath("platform-overview.png"),
    fullPage: true,
  });
  await page
    .getByRole("combobox", { name: "Компания", exact: true })
    .selectOption(company.id);
  await page
    .getByRole("navigation", { name: "Данные платформы" })
    .getByRole("button", { name: "Гости", exact: true })
    .click();
  await expect(
    page.getByRole("table").getByText("Гость Тестовый"),
  ).toBeVisible();
  await page.getByLabel("Имя или телефон").fill("Тестовый");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect
    .poll(() =>
      reads.some((query) => new URLSearchParams(query).get("q") === "Тестовый"),
    )
    .toBeTruthy();
  await page.getByRole("button", { name: "Следующая страница" }).click();
  await expect
    .poll(() => reads.some((query) => query.includes("offset=25")))
    .toBeTruthy();
  await page
    .getByRole("table")
    .getByRole("button", { name: "Посещения", exact: true })
    .click();
  await expect(page.getByText("Посещения: Гость Тестовый")).toBeVisible();
  await expect
    .poll(() =>
      reads.some(
        (query) =>
          query.includes("customerId=22222222") &&
          query.includes(`companyId=${company.id}`),
      ),
    )
    .toBeTruthy();
  await page
    .getByRole("navigation", { name: "Данные платформы" })
    .getByRole("button", { name: "Сотрудники", exact: true })
    .click();
  await expect(page.getByText("staff@example.test")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("platform-staff.png"),
    fullPage: true,
  });
  await page
    .getByRole("navigation", { name: "Режим статистики платформы" })
    .getByRole("button", { name: "Активность" })
    .click();
  await page.getByRole("button", { name: "Управлять компанией" }).click();
  await expect(
    page.getByRole("heading", { name: "Владельцы и контакты" }),
  ).toBeVisible();
  await expect(page.getByText("Причина: По запросу владельца")).toBeVisible();
  await expect(page.getByText("Гостей пришло за 7 дней")).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await page.screenshot({
    path: testInfo.outputPath("company-workspace.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Управлять компанией" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName(company.name);
  await dialog
    .getByRole("button", { name: "Заблокировать компанию", exact: true })
    .click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(
    page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Заблокировать компанию", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("Причина изменения").fill("По запросу владельца");
  await expect(
    page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Заблокировать компанию", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Отмена" })
    .click();
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.getByRole("button", { name: "К списку", exact: true }).click();
  expect(writes).toEqual([]);
  failing = true;
  await page.getByRole("button", { name: "Обновить данные" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Не удалось загрузить данные",
  );
  await expect(page.getByText("Гостей пришло", { exact: true })).toHaveCount(0);
  failing = false;
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(
    page.getByRole("img", { name: "Всего 17 посещений за период" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
