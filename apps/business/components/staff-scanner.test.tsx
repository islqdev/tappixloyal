import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { StaffScanner } from "./staff-scanner";

const { apiMock, mutation, ask } = vi.hoisted(() => ({
  apiMock: vi.fn(), mutation: vi.fn(), ask: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: apiMock }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("./use-confirm", () => ({ useConfirm: () => ({ ask, dialog: null }) }));

type Action = "visit" | "reward" | "credit" | "debit";
const actions: Action[] = ["visit", "reward", "credit", "debit"];
const result = { totalVisits: 3, pointsAdded: 10, balance: 120 };
const customer = {
  id: "customer-one", firstName: "Test", lastName: "Guest",
  totalPoints: 100, totalVisits: 2,
  rewards: [{ id: "reward-one", name: "Gift one", status: "available" }],
};

beforeEach(() => {
  vi.resetAllMocks();
  ask.mockResolvedValue(true);
  mutation.mockResolvedValue(result);
  apiMock.mockImplementation((path: string, init?: RequestInit) => {
    if (path === "/branches") return Promise.resolve([
      { id: "branch-one", name: "Branch one", active: true },
      { id: "branch-two", name: "Branch two", active: true },
    ]);
    if (path === "/staff/customers/lookup") return Promise.resolve(customer);
    return mutation(path, init);
  });
});

async function lookup() {
  await userEvent.type(screen.getByLabelText(/Код клиента или телефон/), "123456");
  await userEvent.click(screen.getByRole("button", { name: "Найти" }));
  await screen.findByRole("heading", { name: "Test Guest" });
}
async function open() {
  render(<StaffScanner />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Сканировать QR" })).toBeEnabled());
  await lookup();
}
async function prepare(action: Action) {
  if (action === "credit" || action === "debit") {
    await userEvent.click(screen.getByRole("button", { name: action === "credit" ? "Начислить бонусы" : "Списать бонусы" }));
    fireEvent.change(screen.getByLabelText("Количество"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Причина"), { target: { value: "Test reason" } });
  }
}
function trigger(action: Action) {
  if (action === "visit") return screen.getByRole("button", { name: /Добавить посещение/ });
  if (action === "reward") return screen.getByRole("button", { name: /Использовать награду/ });
  return screen.getByRole("button", { name: "Подтвердить" });
}
async function runAction(action: Action) {
  await userEvent.click(trigger(action));
  await waitFor(() => expect(screen.getByRole("button", { name: "Следующий клиент" })).toBeEnabled());
}
function request(index: number) {
  const [path, init] = mutation.mock.calls[index] as [string, RequestInit];
  return { path, ...JSON.parse(String(init.body)) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test.each(actions)("%s retains its key after a lost response and retires it after success", async (action) => {
  mutation.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open();
  await prepare(action);
  await runAction(action);
  expect(mutation).toHaveBeenCalledTimes(1);
  const first = request(0);
  expect(first.idempotencyKey).toEqual(expect.any(String));
  expect(first.idempotencyKey.length).toBeGreaterThan(0);
  await runAction(action);
  expect(mutation).toHaveBeenCalledTimes(2);
  expect(request(1)).toEqual(first);
  expect(screen.getByRole("status")).toBeInTheDocument();

  if (action === "reward") {
    // A subsequent lookup may still show a stale available reward.
    await userEvent.click(screen.getByRole("button", { name: "Следующий клиент" }));
    await lookup();
  }
  await prepare(action);
  await runAction(action);
  expect(mutation).toHaveBeenCalledTimes(3);
  expect(request(2).idempotencyKey).not.toBe(first.idempotencyKey);
});

test.each(actions)("%s uses a different key when the branch changes after a lost response", async (action) => {
  mutation.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open();
  await prepare(action);
  await runAction(action);
  await userEvent.selectOptions(screen.getByLabelText("Точка"), "branch-two");
  await runAction(action);
  expect(request(0).idempotencyKey).toEqual(expect.any(String));
  expect(request(1).branchId).toBe("branch-two");
  expect(request(1).idempotencyKey).not.toBe(request(0).idempotencyKey);
});

test.each(["amount", "reason", "operation", "customer"])("bonus key changes with %s", async (changed) => {
  mutation.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open();
  await prepare("credit");
  await runAction("credit");
  if (changed === "amount") fireEvent.change(screen.getByLabelText("Количество"), { target: { value: "30" } });
  if (changed === "reason") fireEvent.change(screen.getByLabelText("Причина"), { target: { value: "Another reason" } });
  if (changed === "operation") await userEvent.click(screen.getByRole("button", { name: "Списать бонусы" }));
  if (changed === "customer") {
    await userEvent.click(screen.getByRole("button", { name: "Следующий клиент" }));
    apiMock.mockImplementationOnce(() => Promise.resolve({ ...customer, id: "customer-two" }));
    await lookup();
    await prepare("credit");
  }
  await runAction("credit");
  expect(request(1).idempotencyKey).not.toBe(request(0).idempotencyKey);
});

test.each(actions)("%s synchronously guards duplicate actions and freezes selection while pending", async (action) => {
  const pending = deferred<typeof result>();
  mutation.mockReturnValue(pending.promise);
  await open();
  await prepare(action);
  const button = trigger(action);
  const form = button.closest("form");
  act(() => {
    if (form) {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    } else {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
  await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button", { name: "Следующий клиент" })).toBeDisabled();
  expect(screen.getByLabelText("Точка")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Начислить бонусы" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Списать бонусы" })).toBeDisabled();
  if (form) {
    expect(screen.getByLabelText("Количество")).toBeDisabled();
    expect(screen.getByLabelText("Причина")).toBeDisabled();
  }
  await act(async () => { pending.resolve(result); });
  expect(screen.getByRole("button", { name: "Следующий клиент" })).toBeEnabled();
  expect(screen.getByLabelText("Точка")).toBeEnabled();
});

test("reward confirmation guards other actions before awaiting consent and unlocks on cancel", async () => {
  const confirmation = deferred<boolean>();
  ask.mockReturnValue(confirmation.promise);
  await open();
  const reward = trigger("reward"), visit = trigger("visit");
  act(() => {
    reward.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    reward.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    visit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(mutation).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Следующий клиент" })).toBeDisabled();
  expect(screen.getByLabelText("Точка")).toBeDisabled();
  await act(async () => { confirmation.resolve(false); });
  expect(trigger("visit")).toBeEnabled();
  expect(mutation).not.toHaveBeenCalled();
  await runAction("visit");
  expect(mutation).toHaveBeenCalledTimes(1);
});
