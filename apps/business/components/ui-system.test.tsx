import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { ResultNotice } from "./ui-system";

// ResultNotice заменила девять плашек, каждая из которых показывала успех и
// ошибку одним оформлением: «Не удалось выполнить операцию» выводилось зелёным
// с галочкой. Проверяется не вид, а то, чем плашка себя объявляет — именно это
// и было сломано, и именно это не видит ни один визуальный аудит: контраст был
// в норме, ничего не обрезано, кегль нормальный.

describe("ResultNotice", () => {
  test("без сообщения не занимает места", () => {
    const { container } = render(<ResultNotice notice={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  test("успех объявлен как успех", () => {
    render(<ResultNotice notice={{ text: "Настройки сохранены", ok: true }} />);

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Настройки сохранены");
    expect(status).toHaveClass("is-ok");
    // polite — успех не должен прерывать чтение.
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("ошибка объявлена как ошибка", () => {
    render(<ResultNotice notice={{ text: "Не удалось сохранить", ok: false }} />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Не удалось сохранить");
    expect(alert).toHaveClass("is-error");
    // assertive — неудачу скринридер должен получить сразу, role="status"
    // для неё слишком тих.
    expect(alert).toHaveAttribute("aria-live", "assertive");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("тон не зависит от текста сообщения", () => {
    // Ровно тот случай, ради которого примитив и появился: текст говорит об
    // ошибке, но операция удалась — оформление обязано следовать флагу, а не
    // словам. Обратный случай (успешный текст с ok:false) так же валиден.
    render(<ResultNotice notice={{ text: "Не удалось отправить 2 из 40", ok: true }} />);

    expect(screen.getByRole("status")).toHaveClass("is-ok");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("успех и ошибка отличаются классом, а не только цветом в CSS", () => {
    // Тон должен читаться из разметки: правило в таблице стилей может быть
    // перебито поколением поверх, а класс — договор между компонентом и
    // проверками.
    const { rerender, container } = render(
      <ResultNotice notice={{ text: "Готово", ok: true }} />,
    );
    const okClass = container.firstElementChild?.className;

    rerender(<ResultNotice notice={{ text: "Готово", ok: false }} />);
    const errClass = container.firstElementChild?.className;

    expect(okClass).not.toBe(errClass);
    expect(okClass).toContain("is-ok");
    expect(errClass).toContain("is-error");
  });
});
