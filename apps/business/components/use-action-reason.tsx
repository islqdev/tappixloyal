"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import type { ConfirmRequest } from "./use-confirm";

export function useActionReason() {
  const [pending, setPending] = useState<ConfirmRequest | null>(null);
  const [reason, setReason] = useState("");
  const resolveRef = useRef<((reason: string | null) => void) | null>(null);
  const close = useCallback((value: string | null) => {
    resolveRef.current?.(value);
    resolveRef.current = null;
    setPending(null);
  }, []);
  useEffect(() => () => resolveRef.current?.(null), []);
  const ref = useDialogFocusTrap<HTMLDivElement>(pending !== null, () =>
    close(null),
  );
  const ask = useCallback(
    (request: ConfirmRequest) =>
      new Promise<string | null>((resolve) => {
        resolveRef.current?.(null);
        resolveRef.current = resolve;
        setReason("");
        setPending(request);
      }),
    [],
  );
  const valid =
    [...reason.trim()].length >= 5 && [...reason.trim()].length <= 500;
  const dialog = pending ? (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close(null);
      }}
    >
      <div
        ref={ref}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="action-reason-title"
      >
        <span className="confirm-icon">
          <AlertTriangle aria-hidden="true" />
        </span>
        <h2 id="action-reason-title">{pending.title}</h2>
        {pending.description && <p>{pending.description}</p>}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) close(reason.trim());
          }}
        >
          <label htmlFor="action-reason">Причина изменения</label>
          <textarea
            id="action-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required
            minLength={5}
            maxLength={500}
            rows={3}
            aria-describedby="action-reason-help"
          />
          <small id="action-reason-help">
            От 5 до 500 символов. Причина сохранится в журнале действий.
          </small>
          <div className="confirm-actions">
            <button type="button" onClick={() => close(null)}>
              Отмена
            </button>
            <button type="submit" className="confirm-proceed" disabled={!valid}>
              {pending.confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null;
  return { ask, dialog };
}
