"use client";

import { useEffect, useId, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import styles from "./subscription-capacity.module.css";

const resources = {
  customers: { label: "Клиенты", description: "" },
  staff: { label: "Сотрудники", description: "Неудалённые сотрудники, включая заблокированных." },
  branches: { label: "Филиалы", description: "" },
  smart_links: { label: "Смарт-ссылки", description: "Устройства, включая неактивные." },
  messages_monthly: { label: "Уведомления", description: "Все статусы, включая очередь и ошибки." },
};
type ResourceCode = keyof typeof resources;
type CapacityItem = {
  code: ResourceCode;
  enabled: boolean;
  limit: number | null;
  used: number;
  remaining: number | null;
  state: "available" | "exhausted" | "disabled" | "unlimited";
  source: "plan" | "override";
  overrideEndsAt: string | null;
  period?: { from: string; to: string; timezone: string };
};
type Capacity = { asOf: string; subscriptionStatus: string; readOnly: boolean; items: CapacityItem[] };
type LoadState = { status: "loading" | "error" } | { status: "ready"; data: Capacity };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    || !Number.isFinite(Date.parse(value))) return false;
  // Date.parse normalizes impossible calendar dates such as February 30.
  const wallTime = value.slice(0, 19);
  return new Date(`${wallTime}Z`).toISOString().slice(0, 19) === wallTime;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPeriod(value: unknown): value is NonNullable<CapacityItem["period"]> {
  if (!isRecord(value) || !isTimestamp(value.from) || !isTimestamp(value.to)
    || Date.parse(value.from) >= Date.parse(value.to) || typeof value.timezone !== "string" || !value.timezone) return false;
  try {
    new Intl.DateTimeFormat("ru-RU", { timeZone: value.timezone });
    return true;
  } catch { return false; }
}

function isItem(value: unknown): value is CapacityItem {
  if (!isRecord(value) || typeof value.code !== "string" || !Object.hasOwn(resources, value.code)
    || typeof value.enabled !== "boolean" || !isCount(value.used)
    || !(value.limit === null || isCount(value.limit)) || !(value.remaining === null || isCount(value.remaining))
    || (value.source !== "plan" && value.source !== "override")
    || !(value.overrideEndsAt === null || isTimestamp(value.overrideEndsAt))
    || (value.source === "plan" && value.overrideEndsAt !== null)
    || (value.period !== undefined && !isPeriod(value.period))) return false;
  if (!value.enabled) return value.state === "disabled" && value.remaining === 0;
  if (value.limit === null) return value.state === "unlimited" && value.remaining === null;
  const remaining = Math.max(0, value.limit - value.used);
  return value.remaining === remaining && value.state === (remaining > 0 ? "available" : "exhausted");
}

function isCapacity(value: unknown): value is Capacity {
  if (!isRecord(value) || !isTimestamp(value.asOf) || typeof value.subscriptionStatus !== "string"
    || !value.subscriptionStatus.trim() || typeof value.readOnly !== "boolean" || !Array.isArray(value.items)) return false;
  // Missing or duplicate resources must not silently become zero usage or unlimited access.
  return value.items.length === Object.keys(resources).length && value.items.every(isItem)
    && new Set(value.items.map(item => item.code)).size === value.items.length;
}

function Timestamp({ value, timezone }: { value: string; timezone: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString("ru-RU", {
    timeZone: timezone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  })}</time>;
}

function CapacityRow({ item, timezone }: { item: CapacityItem; timezone: string }) {
  const resource = resources[item.code];
  const notifications = item.code === "messages_monthly";
  const state = (notifications
    ? { available: "В пределах тарифного объёма", exhausted: "Тарифный объём исчерпан", disabled: "Не предусмотрено условиями", unlimited: "Тариф без лимита по количеству" }
    : { available: "Есть остаток", exhausted: "Лимит исчерпан", disabled: "Недоступно", unlimited: "Без ограничений по количеству" })[item.state];
  return <li className={styles.row}>
    <div className={styles.resource}>
      <h3>{resource.label}</h3>
      {resource.description && <p>{resource.description}</p>}
      <p className={styles.condition}>
        <span className={styles.state}>{state}</span>
        {item.source === "override" && <span className={styles.badge}>Индивидуальные условия</span>}
      </p>
      {item.source === "override" && item.overrideEndsAt && <p>До <Timestamp value={item.overrideEndsAt} timezone={timezone} /> ({timezone})</p>}
      {item.limit !== null && item.used > item.limit && <p>Выше лимита на {(item.used - item.limit).toLocaleString("ru-RU")}</p>}
      {item.code === "messages_monthly" && (item.period ? <p>
        С <Timestamp value={item.period.from} timezone={item.period.timezone} /> до <Timestamp value={item.period.to} timezone={item.period.timezone} /> (не включительно), {item.period.timezone}
      </p> : <p>Период не указан</p>)}
    </div>
    <dl className={styles.metrics}>
      <div><dt>{notifications ? "Создано за месяц" : "Использовано"}</dt><dd>{item.used.toLocaleString("ru-RU")}</dd></div>
      <div><dt>Лимит</dt><dd>{item.limit === null ? (item.state === "unlimited" ? "Без лимита" : "Не применяется") : item.limit.toLocaleString("ru-RU")}</dd></div>
      <div><dt>{notifications ? "Остаток по тарифу" : "Осталось"}</dt><dd>{item.remaining === null ? "Не ограничено" : item.remaining.toLocaleString("ru-RU")}</dd></div>
    </dl>
  </li>;
}

export function SubscriptionCapacity() {
  const headingId = useId();
  const [request, setRequest] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    api<unknown>("/subscription/capacity", { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState(isCapacity(data) ? { status: "ready", data } : { status: "error" });
    }).catch(() => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [request]);

  function refresh() {
    setState({ status: "loading" });
    setRequest(value => value + 1);
  }

  const data = state.status === "ready" ? state.data : null;
  const timezone = data?.items.find(item => item.code === "messages_monthly")?.period?.timezone ?? "UTC";
  return <section className={styles.section} aria-labelledby={headingId}>
    <header className={styles.header}>
      <div>
        <h2 id={headingId}>Лимиты компании</h2>
        <p>С учётом индивидуальных условий.</p>
        {data && <p>Данные на <Timestamp value={data.asOf} timezone={timezone} /> ({timezone})</p>}
      </div>
      <button type="button" className={styles.refresh} aria-label="Обновить лимиты" title="Обновить лимиты" disabled={state.status === "loading"} onClick={refresh}>
        <RefreshCw size={18} aria-hidden="true" />
      </button>
    </header>
    <div aria-busy={state.status === "loading"}>
      {state.status === "loading" && <div className={styles.loading}>
        <p role="status">Загружаем лимиты...</p>
        <div className={styles.skeleton} aria-hidden="true">{Object.keys(resources).map(code => <span key={code} />)}</div>
      </div>}
      {state.status === "error" && <div className={styles.error}>
        <p role="alert">Не удалось загрузить лимиты. Использование и остатки сейчас неизвестны.</p>
        <button type="button" className={styles.retry} onClick={refresh}><RefreshCw size={16} aria-hidden="true" />Повторить загрузку</button>
      </div>}
      {data && <>
        {data.readOnly && <p className={styles.readOnly} role="note">
          <strong>Только просмотр.</strong> {data.subscriptionStatus === "expired" ? "Подписка завершена. " : "Изменения недоступны. "}
          Остатки лимитов не возобновляют доступ к изменениям. Условия доступа можно уточнить в поддержке.
        </p>}
        <ul className={styles.rows} aria-label="Использование ресурсов">
          {Object.keys(resources).map(code => <CapacityRow key={code} item={data.items.find(item => item.code === code)!} timezone={timezone} />)}
        </ul>
        <p className={styles.explanation}>Это число созданных уведомлений, не число успешных доставок. Остаток по тарифу не является жёстким ограничением отправок или расходов и не подключает платные сервисы отправки.</p>
      </>}
    </div>
    <footer className={styles.footer}><a href={`mailto:hello@tappix.kz?subject=${encodeURIComponent("Tappix: лимиты компании")}`}>Обсудить лимиты</a></footer>
  </section>;
}
