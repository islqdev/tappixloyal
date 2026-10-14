import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BusinessLogin } from "./business-login";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
afterEach(() => vi.unstubAllGlobals());

it("requests the authenticator code without advertising a development bypass", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    json: async () => ({ success: true, data: { mfaRequired: true, mfaChallenge: "test-challenge" } }),
  }));
  render(<BusinessLogin />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@example.test" } });
  fireEvent.change(screen.getByLabelText("Пароль"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(await screen.findByLabelText("Код подтверждения")).toBeVisible();
  expect(screen.getByRole("alert")).not.toHaveTextContent(/000000|локальной версии/);
  expect(replace).not.toHaveBeenCalled();
});
