import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PlatformAttention } from "./platform-attention";

it("filters actual attention reasons and opens the selected company", async () => {
  const all = [
    {
      id: "one",
      name: "Кофейня",
      slug: "coffee",
      reasons: ["program_missing", "no_visit"],
      ownerEmail: "owner@example.test",
    },
    {
      id: "two",
      name: "Салон",
      slug: "salon",
      reasons: ["subscription_expiring"],
    },
  ];
  const request = vi.fn(async (path: string) => {
    const params = new URL(path, "http://test.local").searchParams;
    const items = all.filter(
      (item) =>
        (!params.get("reason") ||
          item.reasons.includes(params.get("reason")!)) &&
        (!params.get("q") || item.ownerEmail === params.get("q")),
    );
    return { items, total: items.length, offset: 0, limit: 25 };
  });
  const open = vi.fn();
  render(<PlatformAttention request={request} onOpen={open} version={0} />);
  await screen.findByText("Кофейня");
  fireEvent.change(screen.getByLabelText("Причина внимания"), {
    target: { value: "subscription_expiring" },
  });
  fireEvent.click(await screen.findByText("Салон"));
  expect(screen.queryByText("Кофейня")).not.toBeInTheDocument();
  expect(open).toHaveBeenCalledWith("two");
  fireEvent.change(screen.getByLabelText("Причина внимания"), {
    target: { value: "" },
  });
  fireEvent.change(
    await screen.findByLabelText("Найти компанию в списке внимания"),
    { target: { value: "owner@example.test" } },
  );
  fireEvent.click(screen.getByText("Найти компанию"));
  await screen.findByText("Кофейня");
  expect(screen.queryByText("Салон")).not.toBeInTheDocument();
});

it("does not present a failed check as healthy companies and retries", async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue({ items: [] });
  render(<PlatformAttention request={request} onOpen={vi.fn()} version={0} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Не удалось проверить",
  );
  expect(
    screen.queryByText(/нет компаний, требующих внимания/),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Повторить проверку"));
  await waitFor(() =>
    expect(
      screen.getByText(/нет компаний, требующих внимания/),
    ).toBeInTheDocument(),
  );
});
