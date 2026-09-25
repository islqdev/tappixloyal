import { render, screen } from "@testing-library/react";
import { test, expect, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string) => api(path) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("./use-confirm", () => ({ useConfirm: () => ({ ask: vi.fn(), dialog: null }) }));

import { CustomerDetailPage } from "./customer-detail-page";

test("shows one set of customer actions", async () => {
  api.mockImplementation((path: string) => {
    if (path === "/customers/customer-1") return Promise.resolve({
      id: "customer-1", firstName: "Мадина", lastName: "Тест", phone: "+77003333333",
      totalVisits: 2, totalPoints: 100, level: "basic", createdAt: "2026-09-24T00:00:00Z",
    });
    if (path === "/customers/customer-1/history") return Promise.resolve({ bonuses: [], visits: [] });
    return Promise.resolve([]);
  });

  render(<CustomerDetailPage id="customer-1" />);

  expect(await screen.findByRole("button", { name: "Начислить бонусы" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Начислить бонусы" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Списать бонусы" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Архивировать" })).toHaveLength(1);
});
