import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { GuestAvatarPicker } from "./guest-avatar-picker";

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

test("preset selection survives remount and is isolated per account", async () => {
  const first = render(<GuestAvatarPicker accountKey="a:1" initial="А" />);
  await userEvent.click(screen.getByRole("button", { name: "Выбрать аватар" }));
  await userEvent.click(screen.getByRole("button", { name: "Мужской аватар 3" }));
  expect(localStorage.getItem("tappix:guest-avatar:a:1")).toBe("m3");
  first.unmount();
  const second = render(<GuestAvatarPicker accountKey="a:1" initial="А" />);
  expect(screen.getByRole("img", { name: "Мужской аватар 3" })).toBeVisible();
  second.rerender(<GuestAvatarPicker accountKey="a:2" initial="Б" />);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Выбрать аватар" })).toHaveTextContent("Б");
});

test("unknown saved values cannot supply a photo or create extra choices", async () => {
  localStorage.setItem("tappix:guest-avatar:a:1", "https://example.com/photo.jpg");
  render(<GuestAvatarPicker accountKey="a:1" initial="А" />);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Выбрать аватар" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getAllByRole("button", { name: /аватар \d/ })).toHaveLength(8);
  expect(dialog.querySelector("input, img")).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("blocked storage does not prevent selection and reports the persistence limit", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  render(<GuestAvatarPicker accountKey="a:1" initial="А" />);
  await userEvent.click(screen.getByRole("button", { name: "Выбрать аватар" }));
  await userEvent.click(screen.getByRole("button", { name: "Женский аватар 4" }));
  expect(screen.getByRole("img", { name: "Женский аватар 4" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("до закрытия страницы");
});
