"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Send, Unlink } from "lucide-react";
import { API_URL } from "@/lib/api";
import { csrfHeaders } from "@/lib/csrf";
import styles from "./telegram-connect.module.css";

type TelegramStatus = { configured: boolean; linked: boolean; subscribed: boolean };

async function telegramRequest(path: string, method = "GET") {
  const response = await fetch(`${API_URL}/customer/telegram${path}`, {
    method,
    credentials: "include",
    headers: csrfHeaders("guest"),
  });
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.error?.message || "Не удалось подключить Telegram");
  }
  return result.data;
}

export function TelegramConnect() {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [statusError, setStatusError] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await telegramRequest("") as TelegramStatus);
      setStatusError(false);
    } catch {
      setStatusError(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  async function connect() {
    setBusy(true);
    setMessage("");
    try {
      const { url } = await telegramRequest("/link", "POST") as { url: string };
      window.location.assign(url);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось открыть Telegram");
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!window.confirm("Отключить Telegram от этой карты и прекратить рассылки бизнеса?")) return;
    setBusy(true);
    try {
      await telegramRequest("", "DELETE");
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось отключить Telegram");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.connection} aria-label="Telegram">
      <Send aria-hidden="true" />
      <div className={styles.copy}>
        <strong>{status?.linked ? "Telegram подключён" : "Карта в Telegram"}</strong>
        <p>{statusError
          ? "Не удалось проверить подключение. Попробуйте ещё раз."
          : !status
          ? "Проверяем доступность бота…"
          : status.linked
          ? !status.configured
            ? "Бот сейчас недоступен. Вы можете отключить связь с этой картой."
            : status.subscribed
            ? "Сообщения этого бизнеса включены. Отключить их можно командой /stop в боте."
            : "Подтвердите согласие в боте. Если вы уже нажали /stop, отключите Telegram здесь и подключите заново."
          : status.configured
          ? "Подтвердите свой номер в боте. Предложения включаются только с вашего согласия."
          : "Бот сейчас недоступен. Карта продолжит работать в браузере."}</p>
        {message && <small role="alert">{message}</small>}
      </div>
      {statusError ? (
        <button className={styles.secondary} type="button" onClick={() => void refresh()} disabled={busy}>
          Повторить
        </button>
      ) : status?.linked ? (
        <button className={styles.secondary} type="button" onClick={() => void disconnect()} disabled={busy} title="Отключить Telegram">
          {status.subscribed ? <Check aria-hidden="true" /> : <Unlink aria-hidden="true" />}
          Отключить
        </button>
      ) : (
        <button className={styles.primary} type="button" onClick={() => void connect()} disabled={busy || !status?.configured}>
          <Send aria-hidden="true" /> Добавить карту в Telegram
        </button>
      )}
    </section>
  );
}
