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

  const refresh = useCallback(async () => {
    try {
      setStatus(await telegramRequest("") as TelegramStatus);
      setMessage("");
    } catch {
      setMessage("Не удалось проверить подключение Telegram.");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  if (!status || (!status.configured && !status.linked)) return null;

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
        <strong>{status.linked ? "Telegram подключён" : "Карта в Telegram"}</strong>
        <p>{status.linked
          ? !status.configured
            ? "Бот сейчас недоступен. Вы можете отключить связь с этой картой."
            : status.subscribed
            ? "Сообщения этого бизнеса включены. Отключить их можно командой /stop в боте."
            : "Подтвердите согласие в боте. Если вы уже нажали /stop, отключите Telegram здесь и подключите заново."
          : "Сначала подтвердите свой номер в боте. Предложения включаются только с вашего согласия."}</p>
        {message && <small role="alert">{message}</small>}
      </div>
      {status.linked ? (
        <button className={styles.secondary} type="button" onClick={() => void disconnect()} disabled={busy} title="Отключить Telegram">
          {status.subscribed ? <Check aria-hidden="true" /> : <Unlink aria-hidden="true" />}
          Отключить
        </button>
      ) : (
        <button className={styles.primary} type="button" onClick={() => void connect()} disabled={busy}>
          <Send aria-hidden="true" /> Добавить карту в Telegram
        </button>
      )}
    </section>
  );
}
