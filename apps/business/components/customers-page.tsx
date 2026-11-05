"use client";
import { FormEvent, useEffect, useRef, useState } from "react";
import { AlertTriangle, FileDown, Plus, RefreshCw, Search, Users, X } from "lucide-react";
import { api, download } from "@/lib/api";
import { customerLevelLabel } from "@/lib/labels";
import { SEARCH_DEBOUNCE_MS } from "@/lib/search-requests";
import { SectionShell } from "./section-shell";
import Link from "next/link";
import { Customer, Branch, Notice } from "./management-shared";
import { CustomerMobileCard } from "./owner-ux-primitives";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import customerStyles from "./customers-base.module.css";

export function CustomersPage() {
  const [items, setItems] = useState<Customer[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [q, setQ] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [level, setLevel] = useState("");
  const [segment, setSegment] = useState("");
  const [status, setStatus] = useState("");
  const [lastVisit, setLastVisit] = useState("");
  const [rewardState, setRewardState] = useState("");
  const [registeredFrom, setRegisteredFrom] = useState("");
  const [branch, setBranch] = useState("");
  const [birthday, setBirthday] = useState("");
  const [minPoints, setMinPoints] = useState("");
  const [sort, setSort] = useState("createdAt");
  const [order, setOrder] = useState("desc");
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [filtersReady, setFiltersReady] = useState(false);
  const latestRequest = useRef(0);
  const customerDialog = useDialogFocusTrap<HTMLFormElement>(open, () => { if (!saving) setOpen(false); });
  const query = new URLSearchParams({
    search: searchQ,
    level,
    segment,status,lastVisit,rewardState,registeredFrom,
    branch,
    birthday,
    minPoints,
    sort,
    order,
  }).toString();
  function changeFilter(setValue: (value: string) => void, value: string) {
    setValue(value);
    setPage(1);
  }
  const load = async (signal?: AbortSignal) => {
    const request = ++latestRequest.current;
    setLoading(true);
    setError("");
    try {
      const x = await api<{ items: Customer[]; pages: number; total: number }>(`/customers?limit=20&page=${page}&${query}`, { signal });
      if (request !== latestRequest.current) return;
      setItems(x.items);
      setPages(Math.max(1, x.pages));
      setTotal(x.total);
    } catch (requestError) {
      if (signal?.aborted) return;
      if (request === latestRequest.current) {
        setError(requestError instanceof Error ? requestError.message : "Не удалось загрузить клиентов");
      }
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  };
  useEffect(() => {
    api<Branch[]>("/branches")
      .then(setBranches)
      .catch(() => {});
    try {
      const saved = JSON.parse(sessionStorage.getItem("tappix_customer_filters") || "{}");
      setQ(saved.q || ""); setSearchQ(saved.q || ""); setLevel(saved.level || ""); setSegment(saved.segment||"");setStatus(saved.status||"");setLastVisit(saved.lastVisit||"");setRewardState(saved.rewardState||"");setRegisteredFrom(saved.registeredFrom||"");setBranch(saved.branch || ""); setBirthday(saved.birthday || ""); setMinPoints(saved.minPoints || ""); setSort(saved.sort || "createdAt"); setOrder(saved.order || "desc"); setPage(Number(saved.page) || 1);
    } catch { /* ignore invalid saved filters */ }
    setFiltersReady(true);
  }, []);
  useEffect(() => {
    const value = q.trim();
    if (value === searchQ) return;
    const timer = window.setTimeout(() => changeFilter(setSearchQ, value), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [q, searchQ]);
  useEffect(() => {
    if (!filtersReady) return;
    const controller = new AbortController();
    void load(controller.signal);
    sessionStorage.setItem("tappix_customer_filters", JSON.stringify({q:searchQ,level,segment,status,lastVisit,rewardState,registeredFrom,branch,birthday,minPoints,sort,order,page}));
    return () => controller.abort();
  }, [filtersReady, searchQ, level, segment,status,lastVisit,rewardState,registeredFrom,branch, birthday, minPoints, sort, order, page]);
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const payload = Object.fromEntries(form);
    const digits = String(payload.phone || "").replace(/\D/g, "");
    payload.phone = digits.length === 11 && digits.startsWith("8") ? `+7${digits.slice(1)}` : digits.length === 11 ? `+${digits}` : String(payload.phone || "").trim();
    setSaving(true);
    try {
      await api("/customers", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setOpen(false);
      setMsg("Клиент создан");
      await load();
    } catch (error) {
      setMsg(error instanceof Error ? error.message : "Ошибка");
    } finally { setSaving(false); }
  }
  async function exportCSV() {
    try {
      await download(`/customers/export?${query}`, "tappix-customers.csv");
      setMsg("Экспорт клиентов подготовлен");
    } catch (error) {
      setMsg(error instanceof Error ? error.message : "Ошибка");
    }
  }
  // Активные фильтры — из того же состояния, что уходит в query, поэтому
  // пилюли не могут разойтись с тем, что реально применено к выборке.
  // Сортировка сюда не входит: она задана всегда и снять её нельзя.
  const branchName = branches.find((b) => b.id === branch)?.name ?? branch;
  const activeFilters = [
    segment && { key: "segment", label: `Сегмент: ${({ new: "новые", active: "активные", loyal: "лояльные", at_risk: "требуют внимания", inactive: "неактивные" } as Record<string, string>)[segment] ?? segment}`, clear: () => changeFilter(setSegment, "") },
    branch && { key: "branch", label: `Филиал: ${branchName}`, clear: () => changeFilter(setBranch, "") },
    status && { key: "status", label: `Статус: ${status === "active" ? "активен" : "неактивен"}`, clear: () => changeFilter(setStatus, "") },
    level && { key: "level", label: `Уровень: ${customerLevelLabel(level)}`, clear: () => changeFilter(setLevel, "") },
    lastVisit && { key: "lastVisit", label: `Визит: ${({ "30d": "за 30 дней", "90d": "за 90 дней", older: "более 90 дней назад" } as Record<string, string>)[lastVisit] ?? lastVisit}`, clear: () => changeFilter(setLastVisit, "") },
    rewardState && { key: "rewardState", label: `Награда: ${rewardState === "close" ? "есть прогресс" : "доступна"}`, clear: () => changeFilter(setRewardState, "") },
    birthday && { key: "birthday", label: `День рождения: ${birthday === "today" ? "сегодня" : "в этом месяце"}`, clear: () => changeFilter(setBirthday, "") },
    registeredFrom && { key: "registeredFrom", label: `В программе с ${registeredFrom}`, clear: () => changeFilter(setRegisteredFrom, "") },
    minPoints && { key: "minPoints", label: `Бонусов от ${minPoints}`, clear: () => changeFilter(setMinPoints, "") },
  ].filter(Boolean) as { key: string; label: string; clear: () => void }[];
  // Счётчик у «Ещё фильтров» считает только то, что действительно лежит под
  // раскрытием: сегмент и филиал видны сверху и в него не входят.
  const advancedCount = activeFilters.filter(
    (f) => f.key !== "segment" && f.key !== "branch",
  ).length;

  function resetFilters() {
    setQ("");
    setSearchQ("");
    setPage(1);
    setLevel("");
    setSegment("");setStatus("");setLastVisit("");setRewardState("");setRegisteredFrom("");
    setBranch("");
    setBirthday("");
    setMinPoints("");
    setSort("createdAt");
    setOrder("desc");
  }
  return (
    <SectionShell
      active="/customers"
      className={customerStyles.scope}
      title="Клиенты"
      subtitle="Все клиенты, их прогресс и последние визиты — в одном месте"
    >
      <Notice text={msg} />
      {error && <div className="crm-error" role="alert"><span><AlertTriangle/><strong>Не удалось загрузить клиентов</strong><small>{error}</small></span><button onClick={() => void load()}><RefreshCw/>Повторить</button></div>}
      <div className="toolbar crm-toolbar">
        <label className="searchbox">
          <Search />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Имя или телефон"
          />
        </label>
        <button className="primary-action" onClick={() => setOpen(true)}>
          <Plus />
          Новый клиент
        </button>
      </div>
      {/* Панель фильтров. Десять контролов в одном блоке читались как форма,
          которую нужно заполнить целиком: частое тонуло среди редкого. Наверху
          остались три, которыми пользуются постоянно, остальные — под
          раскрытием. Активные фильтры показаны пилюлями и снимаются по одному:
          раньше единственным способом было «Сбросить», то есть всё сразу. */}
      <section className="crm-filter-panel" aria-label="Фильтры клиентов">
        <div className="crm-filters-primary">
          <label>
            Сегмент
            <select value={segment} onChange={(e) => changeFilter(setSegment, e.target.value)}>
              <option value="">Все сегменты</option>
              <option value="new">Новые</option>
              <option value="active">Активные</option>
              <option value="loyal">Лояльные</option>
              <option value="at_risk">Требуют внимания</option>
              <option value="inactive">Неактивные</option>
            </select>
          </label>
          <label>
            Филиал
            <select value={branch} onChange={(e) => changeFilter(setBranch, e.target.value)}>
              <option value="">Все филиалы</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
          <label>
            Сортировка
            <select
              value={`${sort}:${order}`}
              onChange={(e) => {
                const [v, d] = e.target.value.split(":");
                setSort(v);
                setOrder(d);
                setPage(1);
              }}
            >
              <option value="createdAt:desc">Сначала новые</option>
              <option value="createdAt:asc">Сначала старые</option>
              <option value="name:asc">По имени</option>
              <option value="points:desc">Больше бонусов</option>
              <option value="visits:desc">Больше посещений</option>
            </select>
          </label>
          <button type="button" className="crm-export" onClick={exportCSV}>
            <FileDown aria-hidden="true" />Экспорт CSV
          </button>
        </div>

        {/* aria-live: счётчик у «Ещё фильтров» меняется без перезагрузки, и без
            объявления скринридер не узнает, что под свёрнутым блоком что-то
            выбрано. */}
        <details className="crm-filters-more">
          <summary>
            Ещё фильтры
            {advancedCount > 0 && <b aria-live="polite">{advancedCount}</b>}
          </summary>
          <div className="crm-filters">
            <label>
              Статус
              <select value={status} onChange={(e) => changeFilter(setStatus, e.target.value)}>
                <option value="">Все</option>
                <option value="active">Активен</option>
                <option value="inactive">Неактивен</option>
              </select>
            </label>
            <label>
              Уровень
              <select value={level} onChange={(e) => changeFilter(setLevel, e.target.value)}>
                <option value="">Все уровни</option>
                <option value="basic">Базовый</option>
                <option value="silver">Серебряный</option>
                <option value="gold">Золотой</option>
                <option value="vip">VIP</option>
              </select>
            </label>
            <label>
              Последний визит
              <select value={lastVisit} onChange={(e) => changeFilter(setLastVisit, e.target.value)}>
                <option value="">Любая дата</option>
                <option value="30d">За 30 дней</option>
                <option value="90d">За 90 дней</option>
                <option value="older">Более 90 дней назад</option>
              </select>
            </label>
            <label>
              Награда
              <select value={rewardState} onChange={(e) => changeFilter(setRewardState, e.target.value)}>
                <option value="">Любой прогресс</option>
                <option value="close">Есть прогресс</option>
                <option value="available">Награда доступна</option>
              </select>
            </label>
            <label>
              День рождения
              <select value={birthday} onChange={(e) => changeFilter(setBirthday, e.target.value)}>
                <option value="">Любая дата</option>
                <option value="today">Сегодня</option>
                <option value="month">В этом месяце</option>
              </select>
            </label>
            <label>
              Дата вступления
              <input type="date" value={registeredFrom} onChange={(e) => changeFilter(setRegisteredFrom, e.target.value)} />
            </label>
            <label>
              Бонусов от
              <input
                type="number"
                min="0"
                value={minPoints}
                onChange={(e) => changeFilter(setMinPoints, e.target.value)}
                placeholder="0"
              />
            </label>
          </div>
        </details>

        {activeFilters.length > 0 && (
          <div className="crm-active-filters">
            <span>Применены:</span>
            <ul>
              {activeFilters.map((filter) => (
                <li key={filter.key}>
                  <button type="button" onClick={filter.clear} aria-label={`Убрать фильтр: ${filter.label}`}>
                    {filter.label}
                    <X aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="crm-reset" onClick={resetFilters}>Сбросить всё</button>
          </div>
        )}
      </section>
      {/* Таблица шире карточки и прокручивается внутри неё, поэтому область
          должна быть достижима с клавиатуры и иметь имя — иначе до строк
          не добраться без мыши. */}
      <div
        className={`data-card ${loading ? "is-loading" : ""}`}
        aria-busy={loading}
        role="region"
        aria-label="Таблица клиентов"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th>Клиент</th>
              <th>Телефон</th>
              <th>Сегмент</th>
              <th>Посещения</th>
              <th>Прогресс / баланс</th>
              <th>Последний визит</th>
              <th>Филиал</th>
              <th>Статус</th>
            </tr>
          </thead>
          <tbody>
            {!loading && items.map((c) => (
              <tr key={c.id}>
                <td data-label="Клиент">
                  <Link className="customer-link" href={`/customers/${c.id}`}>
                    <strong>
                      {c.firstName} {c.lastName}
                    </strong>
                  </Link>
                </td>
                <td data-label="Телефон">{c.phone}</td>
                <td data-label="Сегмент">
                  <span className={`customer-segment segment-${c.segment||"new"}`}>{({new:"Новый",active:"Активный",loyal:"Лояльный",at_risk:"Требует внимания",inactive:"Неактивный"} as Record<string,string>)[c.segment||"new"]}</span>
                </td>
                <td data-label="Посещения">{c.totalVisits}</td>
                <td data-label="Баланс">
                  <b>{c.totalPoints} б.</b>
                </td>
                <td data-label="Последний визит">{c.lastVisit?new Date(c.lastVisit).toLocaleDateString("ru-RU"):"Ещё не был"}</td>
                <td data-label="Филиал">{c.lastBranch||"—"}</td>
                <td data-label="Статус"><span className={`owner-status ${c.status||"active"}`}>{c.status==="inactive"?"Неактивен":"Активен"}</span></td>
              </tr>
            ))}
            {loading && Array.from({length:5},(_,index)=><tr className="crm-skeleton" key={index}>{Array.from({length:9},(_,cell)=><td key={cell}><span/></td>)}</tr>)}
          </tbody>
        </table>
        {!loading && !error && !items.length && (
          <div className="zero">
            <Users />
            <strong>{searchQ||segment||branch?"Клиенты не найдены":"Клиентов пока нет"}</strong>
            <p>{searchQ||segment||branch?"Измените фильтры или поисковый запрос.":"Первый клиент появится после регистрации через QR или NFC."}</p>
            {!searchQ&&!segment&&!branch&&<Link className="primary-action" href="/devices">Открыть QR</Link>}
          </div>
        )}
      </div>
      {!loading && !!items.length && <section className="customer-mobile-list" aria-label="Клиенты на мобильном устройстве">
        {items.map((c) => <CustomerMobileCard id={c.id} name={`${c.firstName} ${c.lastName}`} phone={c.phone} level={customerLevelLabel(c.level)} visits={c.totalVisits} points={c.totalPoints} key={`mobile-${c.id}`} />)}
      </section>}
      {!error && <nav className="crm-pagination" aria-label="Пагинация клиентов">
        <span>Найдено: {total}</span>
        <div>
          <button disabled={page <= 1} onClick={() => setPage((x) => x - 1)}>
            Назад
          </button>
          <b>
            {page} / {pages}
          </b>
          <button
            disabled={page >= pages}
            onClick={() => setPage((x) => x + 1)}
          >
            Далее
          </button>
        </div>
      </nav>}
      {open && (
        <div className="sheet-bg" onMouseDown={event => { if(event.target===event.currentTarget&&!saving)setOpen(false) }}>
          <div className="customer-dialog-frame" role="dialog" aria-modal="true" aria-labelledby="new-customer-title">
          <form ref={customerDialog} className="sheet" onSubmit={create}>
            <h2 id="new-customer-title">Новый клиент</h2>
            <label>
              Имя
              <input name="firstName" autoComplete="given-name" required />
            </label>
            <label>
              Фамилия
              <input name="lastName" autoComplete="family-name" />
            </label>
            <label>
              Телефон
              <input name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+7 700 000 00 00" required />
            </label>
            <label>
              Email
              <input name="email" type="email" autoComplete="email" />
            </label>
            <label>
              Дата рождения
              <input name="birthday" type="date" />
            </label>
            <div>
              <button type="button" disabled={saving} onClick={() => setOpen(false)}>
                Отмена
              </button>
              <button className="primary-action" disabled={saving}>{saving?"Создаём…":"Создать"}</button>
            </div>
          </form>
          </div>
        </div>
      )}
    </SectionShell>
  );
}
