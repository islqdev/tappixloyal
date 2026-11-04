import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PremiumGuestWallet } from "./premium-guest-wallet";
import userEvent from "@testing-library/user-event";
import { assetUrl, OFFLINE_MESSAGE } from "@/lib/api";

vi.mock("./telegram-connect", () => ({ TelegramConnect: () => <button>Подключить Telegram</button> }));

describe("PremiumGuestWallet hierarchy", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  function fixture(mode: string, overrides = {}) {
    return {
      customerCode: "123456", bonusValue: 0,
      loyalty: { mode, target: mode === "stamps" ? 5 : 0, progress: 0, remaining: mode === "stamps" ? 5 : 0, eligible: false, completedCycles: 0, rewardTitle: "Чистка", discountPercent: 0 },
      level: { current: "Bronze", next: "Silver", remaining: 500, progress: 0, nextMin: 500 },
      // Legacy visit milestones are not configured/issued rewards.
      nextReward: { title: "Подарок за 25 посещений", remaining: 0, target: 25 },
      ...overrides,
    };
  }

  function loadWallet(wallet: ReturnType<typeof fixture>, rewards: object[] = []) {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify({ success: true, data:
      url.endsWith("/me") ? { firstName: "Анна", company: "Dentline", companySlug: "dentline", points: 20, portal: { logoUrl: "/logo.png", backgroundUrl: "/photo.jpg" } }
        : url.endsWith("/wallet") ? wallet : url.endsWith("/rewards") ? rewards : [],
    }), { status: 200 })));
    render(<PremiumGuestWallet />);
  }

  test("confirmed sixth visit celebrates after closing QR and does not replay on refresh", async () => {
    let visits = 5;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify({ success: true, data:
      url.endsWith("/me") ? { id: "sixth-visit", firstName: "Анна", visits, company: "Кофейня", companySlug: "sixth-visit", portal: {} }
        : url.endsWith("/wallet") ? fixture("stamps", { loyalty: { mode: "stamps", target: 6, progress: visits, remaining: 6 - visits, eligible: visits === 6, rewardTitle: "Кофе" } }) : [],
    }), { status: 200 })));
    render(<PremiumGuestWallet />);
    await screen.findByRole("img", { name: "5 из 6 посещений" });
    expect(screen.queryByTestId("guest-confetti")).toBeNull();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Показать QR" }));
    visits = 6;
    fireEvent.click(screen.getByRole("button", { name: /^Закрыть$/ }));
    await act(() => vi.advanceTimersByTimeAsync(500));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByTestId("guest-confetti")).toBeVisible();
    expect(localStorage.getItem("tappix:guest-celebration:sixth-visit:sixth-visit")).toBe("6:1");
    await act(() => vi.advanceTimersByTimeAsync(4000));
    fireEvent(window, new Event("focus"));
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.queryByTestId("guest-confetti")).toBeNull();
  });

  test("refresh polling runs only while the QR is open and the page is visible", async () => {
    loadWallet(fixture("stamps"));
    await screen.findByRole("button", { name: "Показать QR" });
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const requests = vi.mocked(fetch);
    const initial = requests.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(requests).toHaveBeenCalledTimes(initial);
    fireEvent.click(screen.getByRole("button", { name: "Показать QR" }));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(requests).toHaveBeenCalledTimes(initial + 4);
    expect(screen.queryByRole("main", { name: "Загрузка карты" })).toBeNull();
    visibility.mockReturnValue("hidden");
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(requests).toHaveBeenCalledTimes(initial + 4);
    visibility.mockReturnValue("visible");
    fireEvent.click(screen.getByRole("button", { name: /^Закрыть$/ }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(requests).toHaveBeenCalledTimes(initial + 8);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(requests).toHaveBeenCalledTimes(initial + 8);
  });

  test("QR close queues a fresh snapshot when an older refresh is still in flight", async () => {
    let visits = 4;
    let pause = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const snapshot = visits;
      if (pause) await pending;
      const data = url.endsWith("/me")
        ? { id: "queued", firstName: "Анна", visits: snapshot, company: "Кофейня", companySlug: "queued", points: 0, portal: {} }
        : url.endsWith("/wallet") ? fixture("stamps", { loyalty: { mode: "stamps", target: 5, progress: snapshot, remaining: 5 - snapshot, eligible: snapshot === 5, rewardTitle: "Кофе" } }) : [];
      return new Response(JSON.stringify({ success: true, data }), { status: 200 });
    }));
    render(<PremiumGuestWallet />);
    await screen.findByRole("img", { name: "4 из 5 посещений" });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    pause = true;
    fireEvent(window, new Event("focus"));
    fireEvent.click(screen.getByRole("button", { name: "Показать QR" }));
    visits = 5;
    fireEvent.click(screen.getByRole("button", { name: /^Закрыть$/ }));
    pause = false;
    await act(async () => { release(); await pending; });
    expect(await screen.findByRole("img", { name: "5 из 5 посещений" })).toBeVisible();
    expect(screen.queryByRole("main", { name: "Загрузка карты" })).toBeNull();
  });

  test("the demo navigation is real: a central QR action and eight preset avatars", async () => {
    localStorage.clear();
    loadWallet(fixture("stamps"));
    const nav = await screen.findByRole("navigation", { name: "Навигация по карте" });
    expect(within(nav).getAllByRole("button")).toHaveLength(3);
    expect(within(nav).getByRole("button", { name: "Карта гостя" })).toBeVisible();
    await userEvent.click(within(nav).getByRole("button", { name: "Показать QR" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("123 456");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Выбрать аватар" }));
    const picker = screen.getByRole("dialog", { name: "Выберите аватар" });
    expect(within(picker).getAllByRole("button", { name: /Мужской аватар/ })).toHaveLength(4);
    expect(within(picker).getAllByRole("button", { name: /Женский аватар/ })).toHaveLength(4);
    expect(picker.querySelector('input[type="file"]')).toBeNull();
    await userEvent.click(within(picker).getByRole("button", { name: "Женский аватар 2" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "Выбрать аватар" })).getByRole("img", { name: "Женский аватар 2" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Настройки карты" }));
    expect(screen.getByText("Подключить Telegram")).toBeVisible();
    expect(screen.getByRole("region", { name: "Доступ по email" })).toBeVisible();
  });

  test("settings omit an unconfigured next level", async () => {
    loadWallet(fixture("stamps", { level: { current: "Гость", next: "", remaining: 0, progress: 0, nextMin: 0 } }));
    await userEvent.click(await screen.findByRole("button", { name: "Настройки карты" }));
    expect(document.querySelector(".customer-level")).toBeNull();
  });

  test("the live card leads with the configured reward and offers a working history shortcut", async () => {
    loadWallet(fixture("stamps"));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Чистка");
    expect(screen.getByText("Добрый день")).toBeVisible();
    expect(screen.getByRole("region", { name: "Последний визит" })).toHaveTextContent("Ваш первый визит ещё впереди");
    await userEvent.click(screen.getByRole("button", { name: "Вся история" }));
    expect(screen.getByText("История пока пуста")).toBeVisible();
    expect(screen.getByRole("button", { name: /^История$/ })).toHaveAttribute("aria-current", "page");
  });

  test.each(["points", "stamps", "tier", "discount"])("%s: zero progress, honest reward state, then QR before secondary actions", async mode => {
    loadWallet(fixture(mode));
    const summary = await screen.findByRole("region", { name: "Ближайшая награда" });
    expect(summary).toHaveTextContent(mode === "stamps" ? "Чистка" : "Наград пока нет");
    expect(summary).not.toHaveTextContent("Уже доступна");
    expect(screen.queryByText("Подарок за 25 посещений")).not.toBeInTheDocument();
    const qr = screen.getByRole("button", { name: /Показать QR/ });
    const hero = document.querySelector(".customer-hero")!;
    expect(hero.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summary.compareDocumentPosition(qr) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("Подключить Telegram")).not.toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Навигация по карте" })).getByRole("button", { name: "Показать QR" })).toBe(qr);
    expect(hero).toHaveStyle({ backgroundImage: `linear-gradient(#000a, #000b), url("${assetUrl("/photo.jpg")}")` });
    expect(document.querySelector(".customer-logo img")).toHaveAttribute("src", assetUrl("/logo.png"));
    if (mode === "points") expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("0 ₸");
    if (mode === "stamps") expect(screen.getByRole("img", { name: "0 из 5 посещений" })).toBeVisible();
    if (mode === "tier") expect(hero).toHaveTextContent("Ещё 500 бонусов");
    if (mode === "discount") expect(hero.querySelector(".customer-progress i")).toHaveStyle({ width: "0%" });
    await userEvent.click(qr);
    expect(screen.getByRole("dialog")).toHaveTextContent("123 456");
    expect(screen.getByRole("img", { name: "QR карты для сотрудника" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(qr).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Настройки карты" }));
    expect(screen.getByRole("region", { name: "Доступ по email" })).toBeVisible();
    expect(screen.getByRole("button", { name: "На главный экран" })).toBeVisible();
    expect(screen.getByText("Подключить Telegram")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Карта гостя" }));
    await userEvent.click(screen.getByRole("button", { name: "Награды" }));
    expect(screen.queryByText("Подарок за 25 посещений")).not.toBeInTheDocument();
    expect(screen.getByText(mode === "stamps" ? "Чистка" : "Подарков пока нет")).toBeVisible();
  });

  test.each(["points", "stamps", "tier", "discount"])("%s: issued reward with nearest expiry takes priority over upcoming progress", async mode => {
    loadWallet(fixture(mode), [
      { id: "expired", name: "Просроченная", status: "expired" },
      { id: "redeemed", name: "Использованная", status: "redeemed" },
      { id: "cancelled", name: "Отменённая", status: "cancelled" },
      { id: "later", name: "Позже", status: "available", expiresAt: "2099-12-20T00:00:00Z" },
      { id: "soon", name: "Ближайший подарок", status: "available", expiresAt: "2099-12-10T00:00:00Z" },
      { id: "unlimited", name: "Без срока", status: "available" },
    ]);
    const summary = await screen.findByRole("region", { name: "Ближайшая награда" });
    expect(within(summary).getByRole("heading")).toHaveTextContent("Ближайший подарок");
    expect(summary).toHaveTextContent("Награда доступна");
    await userEvent.click(screen.getByRole("button", { name: "Награды" }));
    expect(screen.queryByText("Следующий подарок")).not.toBeInTheDocument();
    expect(screen.getAllByText("Ближайший подарок")).toHaveLength(1);
    expect(screen.getByText("Использованная")).toBeVisible();
    expect(screen.getByText("Просроченная")).toBeVisible();
  });

  test("reserved reward remains visible without claiming it is available", async () => {
    loadWallet(fixture("points"), [{ id: "reserved", name: "Забронированный подарок", status: "reserved" }]);
    const summary = await screen.findByRole("region", { name: "Ближайшая награда" });
    expect(summary).toHaveTextContent("Забронированный подарок");
    expect(summary).toHaveTextContent("Зарезервирована");
    expect(summary).not.toHaveTextContent("Уже доступна");
  });

  test("completed stamps show the configured reward and eligibility without promising issuance", async () => {
    const wallet = fixture("stamps");
    loadWallet({ ...wallet, loyalty: { ...wallet.loyalty, progress: 5, remaining: 0, eligible: true } }, [
      { id: "redeemed", name: "Чистка", status: "redeemed" },
    ]);
    const summary = await screen.findByRole("region", { name: "Ближайшая награда" });
    expect(summary).toHaveTextContent("Чистка");
    expect(summary).toHaveTextContent("Награда доступна");
    expect(screen.queryByText("Уже доступна")).not.toBeInTheDocument();
  });

  test("a redeemed 6-of-6 reward starts a clearly labelled new stamp cycle", async () => {
    const wallet = fixture("stamps");
    loadWallet({
      ...wallet,
      loyalty: {
        ...wallet.loyalty,
        target: 6,
        progress: 0,
        remaining: 6,
        eligible: false,
        completedCycles: 1,
        rewardTitle: "Кофе",
      },
    }, [{ id: "redeemed", name: "Кофе", status: "redeemed", redeemedAt: "2026-11-03T10:00:00Z" }]);

    expect(await screen.findByRole("img", { name: "0 из 6 посещений" })).toBeVisible();
    expect(screen.getByText("Награда получена")).toBeVisible();
    expect(screen.getByText("Новый цикл начат автоматически")).toBeVisible();
    expect(screen.getByText("Ещё 6 посещений до следующей награды")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Награды" }));
    expect(screen.getAllByText("Кофе")).toHaveLength(2);
    expect(screen.getByText(/^Награда получена /)).toBeVisible();
  });

  test("past expiry overrides a stale available or reserved status", async () => {
    loadWallet(fixture("points"), [
      { id: "expired", name: "Старый подарок", status: "available", expiresAt: "2020-01-01T00:00:00Z" },
      { id: "reserved", name: "Старая бронь", status: "reserved", expiresAt: "2020-01-01T00:00:00Z" },
    ]);
    expect(await screen.findByRole("region", { name: "Ближайшая награда" })).toHaveTextContent("Наград пока нет");
    expect(screen.queryByText("Уже доступна")).not.toBeInTheDocument();
  });
});
test("restores the detailed wallet while retaining Telegram and the customer QR", async () => {
  const profile = { firstName: "Анна", company: "Dentline", companySlug: "dentline", points: 20, portal: {} };
  const wallet = {
    customerCode: "123456", loyalty: { mode: "stamps", target: 5, progress: 2, remaining: 3, rewardTitle: "Подарок" },
    level: { current: "Старт", next: "Серебро", remaining: 80, progress: 20, nextMin: 100 },
    nextReward: { title: "Подарок", remaining: 3 }, referralUrl: "https://example.com/join",
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: true, status: 200, json: async () => ({ success: true, data:
      url.endsWith("/me") ? profile : url.endsWith("/wallet") ? wallet : [] }),
  })));
  try {
    render(<PremiumGuestWallet />);
    await userEvent.click(await screen.findByRole("button", { name: "Настройки карты" }));
    expect(await screen.findByText("Пригласить друга")).toBeVisible();
    expect(screen.getByText("Подключить Telegram")).toBeVisible();
    expect(document.querySelector(".customer-app")).not.toBeNull();
    expect(document.querySelector(".consumer-wallet-shell")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Показать QR" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("123 456");
    await userEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    await userEvent.click(screen.getByRole("button", { name: "История" }));
    expect(screen.getByText("История пока пуста")).toBeVisible();
  } finally { vi.unstubAllGlobals(); }
});

// No session: every wallet call fails, so the component falls back to sign-in.
function signedOut() {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ success: false }) }),
  );
}

function visitWith(search: string) {
  window.history.replaceState({}, "", `/customer${search}`);
}

function walletResponse(path: string) {
  const data = path.endsWith("/me")
    ? { firstName: "Анна", company: "Dentline", companySlug: "dentline", portal: {} }
    : path.endsWith("/wallet")
      ? {
          customerCode: "123456",
          loyalty: { mode: "stamps", target: 5, progress: 2, remaining: 3, rewardTitle: "Подарок" },
          level: { current: "Старт", next: "Серебро", remaining: 80, progress: 20, nextMin: 100 },
          nextReward: { title: "Подарок", remaining: 3 }, referralUrl: "https://example.com/join",
        }
      : [];
  return new Response(JSON.stringify({ success: true, data }), { status: 200 });
}

describe("PremiumGuestWallet logout", () => {
  beforeEach(() => {
    localStorage.clear();
    visitWith("");
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  test.each(["network", "503", "403", "invalid-success"])("%s retains the wallet and allows one pending retry until revocation succeeds", async failure => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const revoke = vi.fn<() => Promise<Response>>().mockImplementationOnce(async () => {
      await pending;
      if (failure === "network") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ success: failure === "invalid-success" }), {
        status: failure === "invalid-success" ? 200 : Number(failure),
      });
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/auth/logout?aud=guest")) return revoke();
      if (path.includes("/auth/")) throw new Error(`Unexpected auth request: ${path}`);
      return walletResponse(path);
    }));
    render(<PremiumGuestWallet />);
    await userEvent.click(await screen.findByRole("button", { name: "Настройки карты" }));
    const button = screen.getByRole("button", { name: "Выйти" });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(revoke).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
    expect(screen.queryByRole("heading", { name: "Откройте свою карту" })).not.toBeInTheDocument();

    await act(async () => finish());
    expect(await screen.findByRole("alert")).toHaveTextContent(failure === "network" ? OFFLINE_MESSAGE : "Не удалось выйти");
    expect(button).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Настройки карты" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Откройте свою карту" })).not.toBeInTheDocument();

    let succeed!: (response: Response) => void;
    revoke.mockReturnValueOnce(new Promise(resolve => { succeed = resolve; }));
    await userEvent.click(screen.getByRole("button", { name: "Повторить выход" }));
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(screen.queryByRole("heading", { name: "Откройте свою карту" })).not.toBeInTheDocument();

    await act(async () => succeed(new Response(JSON.stringify({ success: true, data: { loggedOut: true } }))));
    expect(await screen.findByRole("heading", { name: "Откройте свою карту" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Показать QR" })).not.toBeInTheDocument();
  });

  test("a wallet refresh completing after successful logout cannot restore the session", async () => {
    let pauseRefresh = false;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/auth/logout?aud=guest")) {
        return new Response(JSON.stringify({ success: true, data: { loggedOut: true } }));
      }
      if (pauseRefresh && init?.signal) {
        signals.push(init.signal);
        await pending;
      }
      return walletResponse(path);
    }));
    render(<PremiumGuestWallet />);
    await userEvent.click(await screen.findByRole("button", { name: "Настройки карты" }));
    pauseRefresh = true;
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    fireEvent(window, new Event("focus"));
    expect(signals).toHaveLength(4);
    await userEvent.click(screen.getByRole("button", { name: "Выйти" }));
    expect(await screen.findByRole("heading", { name: "Откройте свою карту" })).toBeVisible();
    expect(signals.every(signal => signal.aborted)).toBe(true);
    await act(async () => finish());
    expect(screen.getByRole("heading", { name: "Откройте свою карту" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Показать QR" })).not.toBeInTheDocument();
  });
});

describe("PremiumGuestWallet loading failures", () => {
  beforeEach(() => {
    localStorage.clear();
    visitWith("");
  });
  afterEach(() => vi.unstubAllGlobals());

  test.each(["network", "503", "refresh503", "wallet", "history", "rewards", "history-envelope", "history-missing"])(
    "%s shows retry instead of sign-in or an empty wallet, then recovers",
    async failure => {
      let recovered = false;
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        if (!recovered) {
          if (failure === "network") throw new TypeError("Failed to fetch");
          if (failure === "refresh503") return new Response("{}", { status: path.includes("/auth/refresh") ? 503 : 401 });
          if (failure === "503" || path.endsWith(`/customer/${failure}`)) return new Response("{}", { status: 503 });
          if (failure === "history-envelope" && path.endsWith("/history")) return new Response(JSON.stringify({ success: false }), { status: 200 });
          if (failure === "history-missing" && path.endsWith("/history")) return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return walletResponse(path);
      }));
      render(<PremiumGuestWallet />);

      expect(await screen.findByRole("alert")).toHaveTextContent(/Не удалось загрузить карту/);
      expect(screen.queryByRole("button", { name: "Получить код в Telegram" })).not.toBeInTheDocument();
      expect(screen.queryByText("История пока пуста")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Показать QR" })).not.toBeInTheDocument();

      recovered = true;
      await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
      expect(await screen.findByRole("button", { name: "Показать QR" })).toBeVisible();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "История" }));
      expect(screen.getByText("История пока пуста")).toBeVisible();
    },
  );

  test("a confirmed 401 shows sign-in even when another wallet request fails", async () => {
    const unauthorized: Response[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/history")) throw new TypeError("Failed to fetch");
      const response = new Response("{}", { status: 401 });
      unauthorized.push(response);
      return response;
    }));
    render(<PremiumGuestWallet />);
    expect(await screen.findByRole("button", { name: "Получить код в Telegram" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
    expect(unauthorized).toHaveLength(4);
    expect(unauthorized.every(response => response.bodyUsed)).toBe(true);
  });
});

describe("PremiumGuestWallet sign-in", () => {
  beforeEach(() => {
    localStorage.clear();
    visitWith("");
    signedOut();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("asks which company the card belongs to when nothing identifies it", async () => {
    render(<PremiumGuestWallet />);

    const field = await screen.findByLabelText(/Компания/);
    expect(field).toBeVisible();
    expect(field).toHaveValue("");
    expect(screen.getByRole("button", { name: "Получить код в Telegram" })).toBeVisible();
    expect(screen.queryByText(/WhatsApp|резервному коду/)).not.toBeInTheDocument();
  });

  test("takes the company from the link", async () => {
    visitWith("?company=docmed");
    render(<PremiumGuestWallet />);

    await waitFor(() =>
      expect(document.querySelector('input[name="company"]')).toHaveValue("docmed"),
    );
    // Known tenant: nothing to ask the guest about.
    expect(screen.queryByLabelText(/Компания/)).not.toBeInTheDocument();
  });

  test("remembers the company from a previous visit", async () => {
    localStorage.setItem("tappix_guest_company", "docmed");
    render(<PremiumGuestWallet />);

    await waitFor(() =>
      expect(document.querySelector('input[name="company"]')).toHaveValue("docmed"),
    );
  });

  test("never falls back to a particular tenant", async () => {
    render(<PremiumGuestWallet />);

    await screen.findByLabelText(/Компания/);
    expect(document.querySelector('input[name="company"]')).not.toHaveValue("dentline");
  });

  test("Telegram failure keeps the form usable and offers email without displaying account-specific errors", async () => {
    const fetch=vi.fn(async(input:RequestInfo | URL)=> String(input).endsWith("/otp/request")
      ? new Response(JSON.stringify({success:false,error:{code:"TELEGRAM_UNAVAILABLE",message:"Не удалось отправить код в Telegram. Проверьте, что бот не заблокирован"}}),{status:503})
      : new Response("{}",{status:401}));
    vi.stubGlobal("fetch",fetch);
    render(<PremiumGuestWallet/>);
    await userEvent.type(await screen.findByLabelText(/Компания/),"demo");
    await userEvent.type(screen.getByLabelText("Телефон, указанный в карте"),"+77000000000");
    await userEvent.click(screen.getByRole("button",{name:"Получить код в Telegram"}));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Повторите попытку/);
    expect(screen.queryByText(/бот не заблокирован/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Телефон, указанный в карте")).toHaveValue("+77000000000");
    expect(screen.queryByLabelText("6-значный код")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button",{name:"Войти по подтверждённому email"}));
    expect(screen.getByText(/прежнем устройстве/)).toBeVisible();
    expect(screen.getByLabelText("Email")).toBeVisible();
    expect(fetch.mock.calls.filter(([url])=>String(url).endsWith("/otp/request"))).toHaveLength(1);
  });

  test("a failed HTTP response cannot advance Telegram login even with a success envelope", async () => {
    vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo | URL)=> String(input).endsWith("/otp/request")
      ? new Response(JSON.stringify({success:true}),{status:503}) : new Response("{}",{status:401})));
    render(<PremiumGuestWallet/>);
    await userEvent.type(await screen.findByLabelText(/Компания/),"demo");
    await userEvent.type(screen.getByLabelText("Телефон, указанный в карте"),"+77000000000");
    await userEvent.click(screen.getByRole("button",{name:"Получить код в Telegram"}));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByLabelText("6-значный код")).not.toBeInTheDocument();
  });

  test("Telegram verification failure preserves the code and retries only on request", async () => {
    const fetch=vi.fn(async(input:RequestInfo | URL)=> {
      const path=String(input);
      if(path.endsWith("/otp/request"))return new Response(JSON.stringify({success:true,data:{sent:true}}));
      if(path.endsWith("/otp/verify"))return new Response(JSON.stringify({success:false,error:{code:"OTP_INVALID"}}),{status:401});
      return new Response("{}",{status:401});
    });
    vi.stubGlobal("fetch",fetch);
    render(<PremiumGuestWallet/>);
    await userEvent.type(await screen.findByLabelText(/Компания/),"demo");
    await userEvent.type(screen.getByLabelText("Телефон, указанный в карте"),"+77000000000");
    await userEvent.click(screen.getByRole("button",{name:"Получить код в Telegram"}));
    await userEvent.type(await screen.findByLabelText("6-значный код"),"123456");
    await userEvent.click(screen.getByRole("button",{name:"Открыть карту"}));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Неверный или истёкший код/);
    expect(screen.getByLabelText("6-значный код")).toHaveValue("123456");
    expect(fetch.mock.calls.filter(([url])=>String(url).endsWith("/otp/verify"))).toHaveLength(1);
    await userEvent.click(screen.getByRole("button",{name:"Изменить номер или запросить новый код"}));
    expect(screen.getByLabelText("Телефон, указанный в карте")).toHaveValue("+77000000000");
    expect(fetch.mock.calls.filter(([url])=>String(url).endsWith("/otp/request"))).toHaveLength(1);
  });
});
