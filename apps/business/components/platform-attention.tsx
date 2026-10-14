"use client";

import { useState } from "react";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
} from "lucide-react";
import { usePlatformData } from "./platform-activity";
import styles from "./platform-company-workspace.module.css";

export const attentionLabels: Record<string, string> = {
  program_missing: "Программа не настроена",
  no_visit: "Нет первого посещения",
  subscription_expiring: "Подписка истекает в течение 7 дней",
  subscription_expired: "Срок подписки закончился",
};
export type PlatformRequest = (
  path: string,
  init?: RequestInit,
) => Promise<unknown>;
type Attention = {
  items: {
    id: string;
    name: string;
    slug: string;
    reasons: string[];
    ownerName?: string;
    ownerEmail?: string;
    subscriptionEndsAt?: string;
  }[];
  asOf: string;
  total: number;
  limit: number;
  offset: number;
};

export function PlatformAttention({
  request,
  onOpen,
  version,
}: {
  request: PlatformRequest;
  onOpen: (id: string) => void;
  version: number;
}) {
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState("");
  const [offset, setOffset] = useState(0);
  const params = new URLSearchParams({
    q: search,
    reason,
    limit: "25",
    offset: String(offset),
  });
  const { data, failed } = usePlatformData<Attention>(
    `/admin/attention?${params}`,
    request,
    revision + version,
  );
  const items = data?.items;
  return (
    <section
      className={styles.workspace}
      aria-label="Компании, которым нужна помощь"
    >
      <div className={styles.heading}>
        <div>
          <h2>Требуют внимания</h2>
          <p>Запуск программы и сроки подписки</p>
        </div>
        <button
          title="Обновить список внимания"
          aria-label="Обновить список внимания"
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw size={18} />
        </button>
      </div>
      {failed ? (
        <div role="alert">
          <p>Не удалось проверить компании.</p>
          <button onClick={() => setRevision((value) => value + 1)}>
            Повторить проверку
          </button>
        </div>
      ) : !data ? (
        <p role="status">Проверяем компании…</p>
      ) : (
        <>
          <form
            className={styles.filters}
            onSubmit={(event) => {
              event.preventDefault();
              setOffset(0);
              setSearch(query.trim());
            }}
          >
            <label>
              <Search size={18} aria-hidden="true" />
              <input
                aria-label="Найти компанию в списке внимания"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Компания или email владельца"
              />
            </label>
            <button type="submit">Найти компанию</button>
            <select
              aria-label="Причина внимания"
              value={reason}
              onChange={(event) => {
                setOffset(0);
                setReason(event.target.value);
              }}
            >
              <option value="">Все причины</option>
              {Object.entries(attentionLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <span>Найдено: {data.total}</span>
          </form>
          {!items?.length ? (
            <p>
              {search || reason
                ? "Нет компаний с такими фильтрами."
                : "По этим проверкам нет компаний, требующих внимания."}
            </p>
          ) : (
            <div className={styles.attentionList}>
              {items.map((item) => (
                <article key={item.id}>
                  <div>
                    <button
                      className={styles.textButton}
                      onClick={() => onOpen(item.id)}
                    >
                      {item.name}
                      <ArrowRight size={16} />
                    </button>
                    <small>
                      {item.ownerName || "Владелец не указан"}
                      {item.ownerEmail ? ` · ${item.ownerEmail}` : ""}
                    </small>
                  </div>
                  <ul>
                    {item.reasons.map((value) => (
                      <li key={value}>
                        {attentionLabels[value] || "Требуется проверка"}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          )}
          {data.total > 25 && (
            <div className={styles.filters}>
              <span>
                {data.offset + 1}–
                {Math.min(data.offset + data.limit, data.total)} из {data.total}
              </span>
              <button
                disabled={offset === 0}
                aria-label="Предыдущие компании"
                title="Предыдущие компании"
                onClick={() => setOffset((value) => Math.max(0, value - 25))}
              >
                <ChevronLeft size={18} />
              </button>
              <button
                disabled={offset + 25 >= data.total}
                aria-label="Следующие компании"
                title="Следующие компании"
                onClick={() => setOffset((value) => value + 25)}
              >
                <ChevronRight size={18} />
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
