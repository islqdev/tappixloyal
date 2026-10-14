import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { it, expect, vi } from "vitest";
import { PlatformActivity, type PlatformMode } from "./platform-activity";

const company = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Тестовая кофейня",
  slug: "test-coffee",
  status: "active",
};
const metrics = {
  companies: 1,
  guests: 40,
  staff: 2,
  visits: 7,
  visitors: 5,
  registrations: 3,
  returning: 2,
  rewards: 1,
};
const activity = {
  asOf: "2026-10-01T06:00:00Z",
  timezone: "Asia/Almaty",
  from: "2026-09-30T19:00:00Z",
  toExclusive: "2026-10-01T19:00:00Z",
  metrics,
  companies: [{ ...company, ...metrics }],
  series: [{ date: "2026-10-01", visits: 7 }],
};
function Harness({
  request,
  initial = "activity",
}: {
  request: (path: string, init?: RequestInit) => Promise<unknown>;
  initial?: PlatformMode;
}) {
  const [mode, setMode] = useState(initial),
    [companyId, setCompany] = useState("");
  return (
    <PlatformActivity
      companies={[company]}
      companyId={companyId}
      onCompany={setCompany}
      mode={mode}
      onMode={setMode}
      request={request}
      onManage={() => {}}
    />
  );
}

it("shows real metrics, changes company/period and opens visits", async () => {
  const request = vi.fn().mockResolvedValue(activity);
  render(<Harness request={request} />);
  expect(
    await screen.findByRole("img", { name: "Всего 7 посещений за период" }),
  ).toBeVisible();
  expect(
    within(screen.getByText("Гостей пришло").closest("article")!).getByText(
      "5",
    ),
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText("Компания"), {
    target: { value: company.id },
  });
  fireEvent.change(screen.getByLabelText("Период"), {
    target: { value: "7d" },
  });
  await waitFor(() =>
    expect(request.mock.lastCall?.[0]).toContain(
      `companyId=${company.id}&period=7d`,
    ),
  );
  request.mockResolvedValue({ items: [], total: 0, limit: 25, offset: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Журнал посещений" }));
  expect(
    await screen.findByText("Ничего не найдено. Измените фильтры."),
  ).toBeVisible();
  expect(request.mock.lastCall?.[0]).toContain("kind=visits");
});

it("hides old metrics during refresh and errors rather than displaying zero", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(activity)
    .mockRejectedValueOnce(new Error("private backend error"))
    .mockResolvedValue(activity);
  render(<Harness request={request} />);
  await screen.findByRole("img");
  fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Не удалось загрузить данные",
  );
  expect(screen.queryByRole("article")).not.toBeInTheDocument();
  expect(screen.queryByText("private backend error")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("img")).toBeVisible();
});

it("ignores stale responses after a company change", async () => {
  let resolveOld!: (value: unknown) => void;
  const request = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    )
    .mockResolvedValue({ ...activity, metrics: { ...metrics, visits: 9 } });
  render(<Harness request={request} />);
  fireEvent.change(screen.getByLabelText("Компания"), {
    target: { value: company.id },
  });
  await screen.findByRole("img", { name: "Всего 9 посещений за период" });
  await act(async () => {
    resolveOld(activity);
  });
  expect(
    screen.getByRole("img", { name: "Всего 9 посещений за период" }),
  ).toBeVisible();
});

it("searches server-side, pages and scopes a guest's visit history", async () => {
  const guest = {
    id: "22222222-2222-4222-8222-222222222222",
    companyId: company.id,
    company: company.name,
    firstName: "Гость",
    lastName: "Тестовый",
    phone: "+77000000000",
    visits: 7,
    points: 100,
    createdAt: activity.asOf,
  };
  const request = vi
    .fn()
    .mockResolvedValue({ items: [guest], total: 30, limit: 25, offset: 0 });
  render(<Harness request={request} initial="guests" />);
  await screen.findByText("Гость Тестовый");
  fireEvent.click(screen.getByRole("button", { name: "Следующая страница" }));
  await waitFor(() =>
    expect(request.mock.lastCall?.[0]).toContain("offset=25"),
  );
  fireEvent.change(screen.getByLabelText("Имя или телефон"), {
    target: { value: "Тестовый" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  await waitFor(() => expect(request.mock.lastCall?.[0]).toContain("offset=0"));
  expect(
    new URL(request.mock.lastCall![0], "https://example.test").searchParams.get(
      "q",
    ),
  ).toBe("Тестовый");
  await screen.findByText("Гость Тестовый");
  fireEvent.click(
    within(screen.getByRole("table")).getByRole("button", {
      name: "Посещения",
    }),
  );
  await waitFor(() =>
    expect(request.mock.lastCall?.[0]).toContain(`customerId=${guest.id}`),
  );
  expect(request.mock.lastCall?.[0]).toContain(`companyId=${company.id}`);
  expect(request.mock.lastCall?.[0]).toContain("period=30d");
});
