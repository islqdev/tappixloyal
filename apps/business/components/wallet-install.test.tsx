import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { WalletInstall } from "./wallet-install";

test("offers honest manual instructions when no install prompt is available", () => {
  render(<WalletInstall />);
  fireEvent.click(screen.getByRole("button", { name: "На главный экран" }));
  expect(screen.getByText(/На iPhone:.*Safari/)).toBeVisible();
  expect(screen.getByText(/Для загрузки карты нужен интернет/)).toBeVisible();
});
