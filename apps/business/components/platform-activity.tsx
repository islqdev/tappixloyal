"use client";

import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import {
  accountStatusLabel,
  companyStatusLabel,
  workspaceRoleLabel,
} from "@/lib/labels";
import styles from "./platform-activity.module.css";

type Company = { id: string; name: string; slug: string; status: string };
type Totals = {
  companies: number;
  guests: number;
  staff: number;
  visits: number;
  visitors: number;
  registrations: number;
  returning: number;
  rewards: number;
};
type Activity = {
  asOf: string;
  timezone: string;
  from: string;
  toExclusive: string;
  metrics: Totals;
  companies: (Company & Totals)[];
  series: { date: string; visits: number }[];
};
type Person = {
  id: string;
  companyId: string;
  company: string;
  firstName: string;
  lastName: string;
  phone?: string;
  email?: string;
  role?: string;
  status?: string;
  visits?: number;
  points?: number;
  lastVisitAt?: string;
  lastLoginAt?: string;
  createdAt: string;
  branch?: string;
};
type Directory = {
  items: Person[];
  total: number;
  limit: number;
  offset: number;
};
export type PlatformMode = "activity" | "guests" | "staff" | "visits";
type Request = (path: string, init?: RequestInit) => Promise<unknown>;

// Hide old scope data while a new query is loading; ignore out-of-order responses.
export function usePlatformData<T>(path: string, request: Request, revision: number) {
  const key = `${path}:${revision}`;
  const [state, setState] = useState<{
    key: string;
    data?: T;
    failed?: boolean;
  }>({ key: "" });
  useEffect(() => {
    const controller = new AbortController();
    request(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setState({ key, data: data as T });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ key, failed: true });
      });
    return () => controller.abort();
  }, [path, key, request]);
  return state.key === key ? state : { key };
}

const number = (value: number) => value.toLocaleString("ru-RU");
const date = (value?: string) =>
  value
    ? new Date(value).toLocaleString("ru-RU", {
        timeZone: "Asia/Almaty",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Нет посещений";

export function PlatformActivity({
  companies,
  companyId,
  onCompany,
  mode,
  onMode,
  request,
  onManage,
  version = 0,
  embedded = false,
}: {
  companies: Company[];
  companyId: string;
  onCompany: (id: string) => void;
  mode: PlatformMode;
  onMode: (mode: PlatformMode) => void;
  request: Request;
  onManage: (id: string) => void;
  version?: number;
  embedded?: boolean;
}) {
  const [period, setPeriod] = useState("today");
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [guest, setGuest] = useState<{
    id: string;
    name: string;
    companyId: string;
  } | null>(null);
  const scope = companies.find((c) => c.id === companyId);
  const effectiveGuest =
    mode === "visits" && guest?.companyId === companyId ? guest : null;
  const [pageScope, setPageScope] = useState("");
  const directoryScope = `${mode}:${companyId}:${period}:${search}:${effectiveGuest?.id || ""}`;
  const pageOffset = directoryScope === pageScope ? offset : 0;
  const params = new URLSearchParams({ companyId, period });
  const endpoint =
    mode === "activity"
      ? `/admin/activity?${params}`
      : `/admin/directory?${new URLSearchParams({ companyId, period, kind: mode, q: search, customerId: effectiveGuest?.id || "", offset: String(pageOffset), limit: "25" })}`;
  const state = usePlatformData<Activity | Directory>(
    endpoint,
    request,
    revision + version,
  );
  const loading = !state.data && !state.failed;
  const activity =
    mode === "activity" ? (state.data as Activity | undefined) : undefined;
  const directory =
    mode !== "activity" ? (state.data as Directory | undefined) : undefined;
  function navigate(next: PlatformMode) {
    setGuest(null);
    setQuery("");
    setSearch("");
    onMode(next);
  }

  return (
    <div className={styles.workspace}>
      <div className={styles.scope}>
        {!embedded && <label>
          Компания
          <select
            value={companyId}
            onChange={(e) => {
              setGuest(null);
              onCompany(e.target.value);
            }}
          >
            <option value="">Все компании</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>}
        {(mode === "activity" || mode === "visits") && (
          <label>
            Период
            <select value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="today">Сегодня</option>
              <option value="7d">Последние 7 дней</option>
              <option value="30d">Последние 30 дней</option>
            </select>
          </label>
        )}
        <button
          type="button"
          onClick={() => setRevision((v) => v + 1)}
          aria-label="Обновить данные"
          title="Обновить данные"
          disabled={loading}
        >
          <RefreshCw size={18} />
        </button>
        {scope && !embedded && (
          <button type="button" onClick={() => onManage(scope.id)}>
            Управлять компанией
          </button>
        )}
      </div>
      <div className={styles.context}>
        <span>{scope ? scope.name : "Вся платформа"}</span>
        <small>
          Время: Алматы (UTC+5)
          {activity && ` · Обновлено ${date(activity.asOf)}`}
        </small>
      </div>
      {!embedded && <nav className={styles.tabs} aria-label="Режим статистики платформы">
        {(
          [
            ["activity", "Активность"],
            ["guests", "Гости"],
            ["staff", "Сотрудники"],
            ["visits", "Посещения"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={mode === id ? "page" : undefined}
            onClick={() => navigate(id)}
          >
            {label}
          </button>
        ))}
      </nav>}
      {effectiveGuest && (
        <div className={styles.guestScope}>
          <button onClick={() => navigate("guests")}>
            <ArrowLeft size={16} /> К гостям
          </button>
          <strong>Посещения: {effectiveGuest.name}</strong>
        </div>
      )}
      {mode !== "activity" && (
        <form
          className={styles.search}
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(query.trim());
          }}
        >
          <label>
            <Search size={18} />
            <input
              aria-label={
                mode === "staff"
                  ? "Имя или email"
                  : mode === "guests"
                    ? "Имя или телефон"
                    : "Имя гостя"
              }
              placeholder={
                mode === "staff"
                  ? "Имя или email"
                  : mode === "guests"
                    ? "Имя или телефон"
                    : "Имя гостя"
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button type="submit">Найти</button>
          {search && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSearch("");
              }}
            >
              Сбросить
            </button>
          )}
        </form>
      )}
      {loading && (
        <p role="status" className={styles.state}>
          Загружаем данные…
        </p>
      )}
      {state.failed && (
        <div role="alert" className={styles.state}>
          <strong>Не удалось загрузить данные</strong>
          <p>Проверьте соединение и повторите запрос.</p>
          <button onClick={() => setRevision((v) => v + 1)}>Повторить</button>
        </div>
      )}
      {activity && (
        <>
          <div className={styles.metrics}>
            {[
              ["Посещения", activity.metrics.visits, "За выбранный период"],
              [
                "Гостей пришло",
                activity.metrics.visitors,
                "Уникальные карты гостей",
              ],
              [
                "Новые гости",
                activity.metrics.registrations,
                "Регистрации за период",
              ],
              ["Награды выданы", activity.metrics.rewards, "Получены гостями"],
            ].map(([label, value, hint]) => (
              <article key={label}>
                <span>{label}</span>
                <strong>{number(value as number)}</strong>
                <small>{hint}</small>
              </article>
            ))}
          </div>
          <div className={styles.summary}>
            <button onClick={() => navigate("guests")}>
              <Users size={17} />
              {number(activity.metrics.guests)} гостевых карт{" "}
              <ArrowRight size={16} />
            </button>
            <button onClick={() => navigate("staff")}>
              Доступы сотрудников: {number(activity.metrics.staff)}{" "}
              <ArrowRight size={16} />
            </button>
            <span>
              <Building2 size={17} />
              {number(activity.metrics.companies)} компаний
            </span>
            <span>
              {number(activity.metrics.returning)} гостей с визитами до начала
              периода
            </span>
          </div>
          <section
            className={styles.chartSection}
            aria-label="Посещения по дням"
          >
            <div className={styles.heading}>
              <h2>Посещения по дням</h2>
              <button onClick={() => navigate("visits")}>
                Журнал посещений <ArrowRight size={16} />
              </button>
            </div>
            {activity.metrics.visits === 0 ? (
              <p>За этот период посещений нет.</p>
            ) : (
              <div
                className={styles.chart}
                role="img"
                aria-label={`Всего ${activity.metrics.visits} посещений за период`}
              >
                {activity.series.map((day) => (
                  <div
                    className={styles.barColumn}
                    key={day.date}
                    title={`${day.date}: ${day.visits}`}
                  >
                    <span
                      className={styles.bar}
                      style={{
                        height: `${Math.max(day.visits ? 2 : 0, (day.visits / Math.max(...activity.series.map((d) => d.visits), 1)) * 100)}%`,
                      }}
                    />
                    <small>{day.date.slice(8)}</small>
                  </div>
                ))}
              </div>
            )}
            <details>
              <summary>Значения по дням</summary>
              <div className={styles.days}>
                {activity.series.map((day) => (
                  <div key={day.date}>
                    <time>{day.date.split("-").reverse().join(".")}</time>
                    <strong>{number(day.visits)}</strong>
                  </div>
                ))}
              </div>
            </details>
          </section>
          <section>
            <div className={styles.heading}>
              <h2>{scope ? "Компания за период" : "Активность компаний"}</h2>
              <small>По числу посещений</small>
            </div>
            <div
              className={styles.tableWrap}
              tabIndex={0}
              aria-label="Активность компаний"
            >
              <table>
                <thead>
                  <tr>
                    <th>Компания</th>
                    <th>Посещения</th>
                    <th>Пришло гостей</th>
                    <th>Новые</th>
                    <th>Награды</th>
                    <th>Статус</th>
                    <th>
                      <span className={styles.srOnly}>Действия</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {activity.companies.map((c) => (
                    <tr key={c.id}>
                      <th scope="row">
                        <button
                          className={styles.link}
                          onClick={() => onCompany(c.id)}
                        >
                          {c.name}
                        </button>
                        <small>{c.slug}</small>
                      </th>
                      <td>{number(c.visits)}</td>
                      <td>{number(c.visitors)}</td>
                      <td>{number(c.registrations)}</td>
                      <td>{number(c.rewards)}</td>
                      <td>{companyStatusLabel(c.status)}</td>
                      <td>
                        <button
                          onClick={() => {
                            onCompany(c.id);
                            navigate("guests");
                          }}
                        >
                          Гости <ArrowRight size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {activity.companies.length === 0 && <p>Компаний не найдено.</p>}
          </section>
        </>
      )}
      {directory && (
        <section>
          <div className={styles.heading}>
            <h2>
              {mode === "guests"
                ? "Гостевые карты"
                : mode === "staff"
                  ? "Сотрудники и владельцы"
                  : "Журнал посещений"}
            </h2>
            <span>Найдено: {number(directory.total)}</span>
          </div>
          {directory.items.length === 0 ? (
            <p className={styles.state}>Ничего не найдено. Измените фильтры.</p>
          ) : (
            <div
              className={styles.tableWrap}
              tabIndex={0}
              aria-label="Результаты поиска"
            >
              <table>
                <thead>
                  <tr>
                    <th>{mode === "visits" ? "Гость" : "Имя"}</th>
                    <th>Компания</th>
                    {mode === "staff" ? (
                      <>
                        <th>Роль</th>
                        <th>Статус</th>
                        <th>Последний вход</th>
                      </>
                    ) : mode === "visits" ? (
                      <>
                        <th>Время</th>
                        <th>Филиал</th>
                        <th>Начислено</th>
                      </>
                    ) : (
                      <>
                        <th>Посещения</th>
                        <th>Баланс</th>
                        <th>Последний визит</th>
                        <th>История</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {directory.items.map((p) => (
                    <tr key={p.id}>
                      <th scope="row">
                        {p.firstName} {p.lastName}
                        <small>{p.phone || p.email}</small>
                      </th>
                      <td>
                        {p.companyId ? (
                          <button
                            className={styles.link}
                            onClick={() => {
                              setGuest(null);
                              onCompany(p.companyId);
                            }}
                          >
                            {p.company}
                          </button>
                        ) : (
                          p.company
                        )}
                      </td>
                      {mode === "staff" ? (
                        <>
                          <td>{workspaceRoleLabel(p.role || "")}</td>
                          <td>{accountStatusLabel(p.status || "")}</td>
                          <td>
                            {p.lastLoginAt ? date(p.lastLoginAt) : "Не входил"}
                          </td>
                        </>
                      ) : mode === "visits" ? (
                        <>
                          <td>{date(p.createdAt)}</td>
                          <td>{p.branch}</td>
                          <td>{p.points}</td>
                        </>
                      ) : (
                        <>
                          <td>{p.visits}</td>
                          <td>{p.points}</td>
                          <td>{date(p.lastVisitAt)}</td>
                          <td>
                            <button
                              onClick={() => {
                                setGuest({
                                  id: p.id,
                                  name: `${p.firstName} ${p.lastName}`.trim(),
                                  companyId: p.companyId,
                                });
                                onCompany(p.companyId);
                                setSearch("");
                                setQuery("");
                                setPeriod("30d");
                                onMode("visits");
                              }}
                            >
                              Посещения <ArrowRight size={14} />
                            </button>
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className={styles.pagination}>
            <span>
              {directory.total
                ? `${pageOffset + 1}–${Math.min(pageOffset + directory.items.length, directory.total)} из ${number(directory.total)}`
                : "0 записей"}
            </span>
            <button
              aria-label="Предыдущая страница"
              title="Предыдущая страница"
              disabled={pageOffset === 0}
              onClick={() => {
                setPageScope(directoryScope);
                setOffset(Math.max(0, pageOffset - 25));
              }}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              aria-label="Следующая страница"
              title="Следующая страница"
              disabled={pageOffset + 25 >= directory.total}
              onClick={() => {
                setPageScope(directoryScope);
                setOffset(pageOffset + 25);
              }}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
