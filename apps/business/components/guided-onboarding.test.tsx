import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const api = vi.fn();
vi.mock("@/lib/api", () => ({ api: (path: string, init?: RequestInit) => api(path, init), assetUrl: (path: string) => path }));
import { GuidedOnboarding } from "./guided-onboarding";

const branch = { id: "branch-a", name: "Central", address: "Main 1", active: true };
const device = { id: "qr-a", branchId: branch.id, name: "Existing QR", kind: "qr", active: true, destination: "join", url: "http://localhost:19088/join/real-token" };
const rules = { welcomeBonus: 25, pointsPerVisit: 2, birthdayBonus: 75, visitsForReward: 8, rewardName: "Saved reward" };
let companyId: string;
let portal: Record<string, unknown>;
let devices: typeof device[];
let failPath: string;
let failWrite: string;
let visitConfirmed: boolean | undefined;

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  api.mockReset();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  companyId = "tenant-a";
  portal = { loyaltyMode: "stamps", stampsTarget: 8, stampReward: "Saved reward", primaryColor: "#123456", welcomeTitle: "Saved welcome", welcomeText: "Saved description", logoUrl: "/saved-logo.png", backgroundUrl: "/saved-photo.jpg", promotionsEnabled: false, referralBonus: 42, secondaryColor: "#654321", cardStyle: "glass" };
  devices = [device];
  failPath = "";
  failWrite = "";
  visitConfirmed = false;
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === failPath || (init?.method && path === failWrite)) throw new Error("Temporary failure");
    if (path === "/auth/me") return { companyId, role: "company_owner" };
    if (path === "/dashboard?period=today") return { onboarding: { testCustomer: visitConfirmed } };
    if (path === "/settings/guest-portal") {
      if (init?.method) portal = JSON.parse(String(init.body));
      return portal;
    }
    if (path === "/loyalty/rules") return rules;
    if (path === "/branches") return [branch];
    if (path === "/devices") {
      if (init?.method) {
        const created = { ...device, ...JSON.parse(String(init.body)) };
        devices.push(created);
        return { id: created.id, url: created.url, token: "real-token" };
      }
      return devices;
    }
    throw new Error(`Unexpected API: ${path}`);
  });
});

test("saved stage status survives reload and navigation does not save edited appearance", async () => {
  let view = render(<GuidedOnboarding />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Программа" });
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Сохранено");
  expect(screen.getAllByRole("listitem")[1]).toHaveTextContent("Сохранено");
  expect(screen.getAllByRole("listitem")[2]).toHaveTextContent("Активен");
  expect(screen.getAllByRole("listitem")[3]).toHaveTextContent("Не подтверждён");
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  fireEvent.change(screen.getByLabelText("Приветствие"), { target: { value: "Unsaved welcome" } });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getAllByRole("listitem")[1]).toHaveTextContent("Не сохранено");
  view.unmount();
  view = render(<GuidedOnboarding />);
  await screen.findByRole("heading", { name: "Программа" });
  expect(screen.getAllByRole("listitem")[1]).toHaveTextContent("Не сохранено");
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getByLabelText("Приветствие")).toHaveValue("Unsaved welcome");
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  expect(screen.getAllByRole("listitem")[1]).toHaveTextContent("Сохранено");
  view.unmount();
  render(<GuidedOnboarding />);
  await screen.findByRole("heading", { name: "Программа" });
  expect(screen.getAllByRole("listitem")[1]).toHaveTextContent("Сохранено");
});

test("checks persisted visits on request and never completes the trial on a scanner click", async () => {
  render(<GuidedOnboarding />);
  const user = await toQR();
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.click(screen.getByRole("link", { name: "Открыть сканер сотрудника" }));
  expect(screen.getByRole("status")).toHaveTextContent("Пробный визит не подтверждён");
  visitConfirmed = true;
  await user.click(screen.getByRole("button", { name: "Проверить посещение" }));
  expect(await screen.findByText("Подтверждённое посещение найдено")).toBeInTheDocument();
  expect(api.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
});

test.each(["failed", "missing"])("%s visit evidence is unknown, never complete or zero", async (kind) => {
  if (kind === "failed") failPath = "/dashboard?period=today";
  else visitConfirmed = undefined;
  render(<GuidedOnboarding />);
  const user = await toQR();
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getByRole("status")).toHaveTextContent("Статус посещения недоступен");
  expect(screen.getAllByRole("listitem")[3]).toHaveTextContent("Нет данных");
});

async function toQR() {
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await screen.findByDisplayValue("Saved welcome");
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  return user;
}

test("four stages preserve saved branding and reuse the real QR without synthetic visits", async () => {
  render(<GuidedOnboarding />);
  const user = await toQR();
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("Программа"), expect.stringContaining("Оформление"), expect.stringContaining("QR"), expect.stringContaining("Пробный визит")]));
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  expect(await screen.findByRole("link", { name: "Открыть карту гостя" })).toHaveAttribute("href", device.url);
  expect(screen.getByTitle("QR регистрации клиента")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getByRole("link", { name: "Открыть сканер сотрудника" })).toHaveAttribute("href", "/scanner");
  expect(screen.getByText("Пробный визит не подтверждён")).toBeInTheDocument();
  expect(api.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
});

test("appearance edits merge fresh settings including logo, photo and unrelated fields", async () => {
  render(<GuidedOnboarding />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.clear(screen.getByLabelText("Приветствие"));
  await user.type(screen.getByLabelText("Приветствие"), "New welcome");
  portal = { ...portal, backgroundUrl: "/new-photo.jpg", referralBonus: 99 };
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  expect(portal).toMatchObject({ welcomeTitle: "New welcome", logoUrl: "/saved-logo.png", backgroundUrl: "/new-photo.jpg", primaryColor: "#123456", referralBonus: 99, promotionsEnabled: false, cardStyle: "glass" });
});

test("loading failure blocks writes and can be retried", async () => {
  failPath = "/settings/guest-portal";
  render(<GuidedOnboarding />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Temporary failure");
  expect(screen.queryByRole("button", { name: "Продолжить" })).not.toBeInTheDocument();
  failPath = "";
  await userEvent.click(screen.getByRole("button", { name: "Повторить загрузку" }));
  await screen.findByRole("heading", { name: "Программа" });
  expect(api.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
});

test("failed device creation keeps the form and draft for retry, never a success screen", async () => {
  devices = [];
  failWrite = "/devices";
  render(<GuidedOnboarding />);
  const user = await toQR();
  fireEvent.change(screen.getByLabelText("Название QR-точки"), { target: { value: "My QR" } });
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Temporary failure");
  expect(screen.getByDisplayValue("My QR")).toBeInTheDocument();
  expect(screen.queryByText("Всё готово")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Открыть карту гостя" })).not.toBeInTheDocument();
  failWrite = "";
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
});

test("ignores legacy cross-tenant drafts and isolates new drafts", async () => {
  localStorage.setItem("tappix_guided_launch", JSON.stringify({ welcomeTitle: "Foreign branding", branchId: "foreign" }));
  const view = render(<GuidedOnboarding />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getByLabelText("Приветствие")).toHaveValue("Saved welcome");
  fireEvent.change(screen.getByLabelText("Приветствие"), { target: { value: "Tenant A draft" } });
  view.unmount();
  companyId = "tenant-b";
  render(<GuidedOnboarding />);
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getByLabelText("Приветствие")).toHaveValue("Saved welcome");
});

test("restores same-tenant drafts but saved appearance changes take precedence", async () => {
  const user = userEvent.setup();
  let view = render(<GuidedOnboarding />);
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  fireEvent.change(screen.getByLabelText("Приветствие"), { target: { value: "My draft" } });
  view.unmount();
  view = render(<GuidedOnboarding />);
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getByLabelText("Приветствие")).toHaveValue("My draft");
  view.unmount();
  portal = { ...portal, welcomeTitle: "New saved branding" };
  render(<GuidedOnboarding />);
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(screen.getByLabelText("Приветствие")).toHaveValue("New saved branding");
});

test("workspace switching before save blocks all mutations", async () => {
  render(<GuidedOnboarding />);
  const user = await toQR();
  companyId = "tenant-b";
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Бизнес изменился");
  expect(api.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
});

test("inactive and non-registration QR devices are not reused", async () => {
  devices = [{ ...device, active: false }, { ...device, id: "reviews", destination: "reviews" }];
  render(<GuidedOnboarding />);
  const user = await toQR();
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  expect(api.mock.calls.filter(([path, init]) => path === "/devices" && init?.method === "POST")).toHaveLength(1);
});

test("does not replace a stored draft with defaults while loading", async () => {
  let resolveIdentity!: (value: unknown) => void;
  api.mockImplementationOnce(() => new Promise((resolve) => { resolveIdentity = resolve; }));
  const saved = JSON.stringify({ draft: { ...rules, welcomeTitle: "Draft" }, base: { welcomeTitle: "Saved welcome" } });
  localStorage.setItem("tappix_guided_launch:tenant-a", saved);
  const view = render(<GuidedOnboarding />);
  expect(screen.getByRole("status")).toHaveTextContent("Загружаем");
  expect(localStorage.getItem("tappix_guided_launch:tenant-a")).toBe(saved);
  view.unmount();
  await act(async () => resolveIdentity({ companyId, role: "company_owner" }));
  await waitFor(() => expect(localStorage.getItem("tappix_guided_launch:tenant-a")).toBe(saved));
});

test.each(["points", "discount", "stamps"])("preserves %s mode and its economics when editing appearance", async (loyaltyMode) => {
  portal = { ...portal, loyaltyMode, cashbackPercent: 7, pointsLifetimeDays: 90, discountStart: 5, discountStep: 2, discountMax: 15 };
  render(<GuidedOnboarding />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  fireEvent.change(screen.getByLabelText("Основной цвет"), { target: { value: "#abcdef" } });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  expect(portal).toMatchObject({ loyaltyMode, cashbackPercent: 7, pointsLifetimeDays: 90, discountStart: 5, discountStep: 2, discountMax: 15, logoUrl: "/saved-logo.png", backgroundUrl: "/saved-photo.jpg" });
  expect(api.mock.calls.filter(([path, init]) => path === "/loyalty/rules" && init?.method)).toHaveLength(0);
});

test("reconciles a device created before a lost response rather than creating a duplicate on retry", async () => {
  devices = [];
  const respond = api.getMockImplementation()!;
  let lost = false;
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    const result = await respond(path, init);
    if (path === "/devices" && init?.method === "POST" && !lost) {
      lost = true;
      throw new Error("Response lost");
    }
    return result;
  });
  render(<GuidedOnboarding />);
  const user = await toQR();
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Response lost");
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  expect(api.mock.calls.filter(([path, init]) => path === "/devices" && init?.method === "POST")).toHaveLength(1);
});

test("a failed settings save preserves edited fields and blocks QR success until retry", async () => {
  render(<GuidedOnboarding />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Программа" });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  fireEvent.change(screen.getByLabelText("Приветствие"), { target: { value: "Retained edit" } });
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  failWrite = "/settings/guest-portal";
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("alert");
  expect(screen.queryByRole("link", { name: "Открыть карту гостя" })).not.toBeInTheDocument();
  failWrite = "";
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  await screen.findByRole("link", { name: "Открыть карту гостя" });
  expect(portal.welcomeTitle).toBe("Retained edit");
});

test("rejects unsafe server URLs without presenting QR success", async () => {
  devices = [{ ...device, url: "javascript:alert(1)" }];
  render(<GuidedOnboarding />);
  const user = await toQR();
  await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не вернул ссылку QR");
  expect(screen.queryByTitle("QR регистрации клиента")).not.toBeInTheDocument();
});

test("storage write failures are visible but do not block safe server operations", async () => {
  const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Quota exceeded"); });
  try {
    render(<GuidedOnboarding />);
    const user = await toQR();
    expect(screen.getByRole("alert")).toHaveTextContent("хранилище браузера недоступно");
    await user.click(screen.getByRole("button", { name: "Сохранить и получить QR" }));
    await screen.findByRole("link", { name: "Открыть карту гостя" });
  } finally {
    storage.mockRestore();
  }
});

test.each(["light", "dark"])("applies the saved %s theme on standalone entry", async (theme) => {
  localStorage.setItem("tappix:theme", theme);
  render(<GuidedOnboarding />);
  await screen.findByRole("heading", { name: "Программа" });
  expect(document.documentElement).toHaveAttribute("data-theme", theme);
});
