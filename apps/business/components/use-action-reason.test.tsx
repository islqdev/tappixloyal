import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useActionReason } from "./use-action-reason";

function Harness({ done }: { done: (value: string | null) => void }) {
  const { ask, dialog } = useActionReason();
  return (
    <>
      <button
        onClick={async () =>
          done(
            await ask({
              title: "Изменить компанию?",
              confirmLabel: "Подтвердить",
            }),
          )
        }
      >
        Изменить
      </button>
      {dialog}
    </>
  );
}

it("requires a meaningful reason, trims it and clears it for the next action", async () => {
  const done = vi.fn();
  render(<Harness done={done} />);
  fireEvent.click(screen.getByText("Изменить"));
  const confirm = screen.getByRole("button", { name: "Подтвердить" });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Причина изменения"), {
    target: { value: "     " },
  });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Причина изменения"), {
    target: { value: "  По запросу владельца  " },
  });
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(done).toHaveBeenCalledWith("По запросу владельца"),
  );
  fireEvent.click(screen.getByText("Изменить"));
  expect(screen.getByLabelText("Причина изменения")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  await waitFor(() => expect(done).toHaveBeenLastCalledWith(null));
});

it("cancels on escape without authorizing the change", async () => {
  const done = vi.fn();
  render(<Harness done={done} />);
  fireEvent.click(screen.getByText("Изменить"));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(done).toHaveBeenCalledWith(null));
});
