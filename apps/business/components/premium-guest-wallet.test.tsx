import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PremiumGuestWallet } from "./premium-guest-wallet";
import userEvent from "@testing-library/user-event";

vi.mock("./telegram-connect", () => ({ TelegramConnect: () => <button>Подключить Telegram</button> }));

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
    expect(await screen.findByText("Пригласить друга")).toBeVisible();
    expect(screen.getByText("Подключить Telegram")).toBeVisible();
    expect(document.querySelector(".customer-app")).not.toBeNull();
    expect(document.querySelector(".consumer-wallet-shell")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Показать карту на кассе" }));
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
});
