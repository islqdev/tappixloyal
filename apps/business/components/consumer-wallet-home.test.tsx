import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/lib/api", () => ({ assetUrl: (path: string) => path }));
vi.mock("./telegram-connect", () => ({ TelegramConnect: () => null }));

import { ConsumerWalletHome } from "./consumer-wallet-home";

const profile = {
  firstName: "Мадина",
  company: "Кофейня",
  logoUrl: "",
  points: 200,
  portal: { primaryColor: "#6352ee", secondaryColor: "#1f3b64", backgroundUrl: "/photo.jpg", logoUrl: "/logo.png", cardStyle: "solid", themeMode: "light" },
};
const wallet = {
  customerCode: "TEST-123",
  loyalty: { mode: "discount", progress: 7, remaining: 8, target: 15, rewardTitle: "", balanceValue: 200, balancePoints: 200, discountPercent: 7 },
  bonusExpiry: { amount: 0 },
  nextReward: { title: "Подарок", remaining: 2 },
};

describe("ConsumerWalletHome", () => {
  test("shows the published card photo, logo and progressive discount", () => {
    render(<ConsumerWalletHome profile={profile} wallet={wallet} rewards={[]} history={[]} qrOpen={false} setQrOpen={vi.fn()} tab="home" setTab={vi.fn()} signOut={vi.fn()} />);

    const card = document.querySelector(".consumer-loyalty-hero");
    expect(card).toHaveClass("has-photo", "card-theme-light", "card-style-solid");
    expect(card).toHaveTextContent("7%");
    expect(card).toHaveTextContent("До максимума ещё 8%");
    expect(card).not.toHaveTextContent("200 бонусов");
    expect(document.querySelector(".consumer-business-mark img")).toHaveAttribute("src", "/logo.png");
    expect(document.querySelector(".consumer-wallet-shell")).toHaveStyle({ "--consumer-card-photo": 'url("/photo.jpg")' });
    expect(screen.queryByText("СЛЕДУЮЩАЯ НАГРАДА")).not.toBeInTheDocument();
  });
});
