"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { CalendarDays, Building2 } from "lucide-react";
import { api } from "@/lib/api";
import { POS_INTEGRATIONS_ENABLED } from "@/lib/pos-integrations";
import { SectionShell } from "./section-shell";
import { BonusDetails, CustomerAction, CustomerDetails, Loading, MetricCard, ReportError, VisitChart, number, periodLabel } from "./analytics-details";
import { AudienceDetails, SalesDetails } from "./analytics-reports";
import type { AnalyticsSummary } from "./analytics-details";
import styles from "./analytics-page.module.css";

type Filters = { period: string; branchId: string; from: string; to: string };
type Tab = "summary" | "customers" | "bonuses" | "sales";
const periods = [
  ["week", "7 дней"], ["month", "30 дней"], ["quarter", "90 дней"],
  ["today", "Сегодня"], ["yesterday", "Вчера"], ["this_month", "Этот месяц"],
  ["previous_month", "Прошлый месяц"], ["custom", "Свой период"],
];
function readFilters(): Filters {
  const params = new URLSearchParams(window.location.search);
  const requested = params.get("period") || "month";
  return { period: periods.some(([value]) => value === requested) ? requested : "month", branchId: params.get("branchId") || "", from: params.get("from") || "", to: params.get("to") || "" };
}
function queryFor(filters: Filters) {
  const params = new URLSearchParams({ period: filters.period });
  if (filters.branchId) params.set("branchId", filters.branchId);
  if (filters.period === "custom") { params.set("from", filters.from); params.set("to", filters.to); }
  return params.toString();
}

export function AnalyticsPage() {
  const [filters, setFilters] = useState<Filters | null>(null);
  const [draft, setDraft] = useState({ from: "", to: "" });
  const [customOpen, setCustomOpen] = useState(false);
  const [data, setData] = useState<{ query: string; value: AnalyticsSummary } | null>(null);
  const [error, setError] = useState<{ query: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [branchError, setBranchError] = useState("");
  const [branchAttempt, setBranchAttempt] = useState(0);
  const [tab, setTab] = useState<Tab>("summary");
  const tabsRef = useRef<HTMLDivElement>(null);
  const query = filters ? queryFor(filters) : null;
  const summary = data?.query === query ? data?.value : null;
  const summaryError = error?.query === query ? error?.message : "";
  const showBonuses = summary?.capabilities.bonusRewards;
  const showSales = summary?.capabilities.sales && POS_INTEGRATIONS_ENABLED;
  const tabs: { id: Tab; label: string }[] = [
    { id: "summary", label: "Сводка" }, { id: "customers", label: "Клиенты" },
    ...(showBonuses ? [{ id: "bonuses" as const, label: "Бонусы и награды" }] : []),
    ...(showSales ? [{ id: "sales" as const, label: "Продажи" }] : []),
  ];
  const activeTab = tabs.some(item => item.id === tab) ? tab : "summary";

  useEffect(() => {
    const sync = () => {
      const value = readFilters();
      setFilters(value);
      setDraft({ from: value.from, to: value.to });
      setCustomOpen(value.period === "custom");
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api<{ id: string; name: string }[]>("/branches", { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) { setBranches(value); setBranchError(""); } })
      .catch(reason => { if (!controller.signal.aborted) setBranchError(reason instanceof Error ? reason.message : "Не удалось загрузить филиалы"); });
    return () => controller.abort();
  }, [branchAttempt]);
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    api<AnalyticsSummary>(`/analytics/summary?${query}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) { setData({ query, value }); setError(null); } })
      .catch(reason => { if (!controller.signal.aborted) setError({ query, message: reason instanceof Error ? reason.message : "Не удалось загрузить аналитику" }); });
    return () => controller.abort();
  }, [query, attempt]);

  function updateFilters(next: Filters) {
    const url = new URL(window.location.href);
    ["period", "branchId", "from", "to"].forEach(key => url.searchParams.delete(key));
    new URLSearchParams(queryFor(next)).forEach((value, key) => url.searchParams.set(key, value));
    window.history.pushState(null, "", url.pathname + url.search + url.hash);
    setFilters(next);
  }
  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault();
    setTab(tabs[next].id);
    tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  const invalidDates = !draft.from || !draft.to || draft.from > draft.to;
  return <SectionShell active="/analytics" title="Аналитика" subtitle="" className={styles.shell}>
    <div className={styles.root} data-testid="analytics-workspace">
      <form className={styles.filters} aria-label="Фильтры аналитики" onSubmit={event => {
        event.preventDefault();
        if (filters && !invalidDates) updateFilters({ ...filters, period: "custom", ...draft });
      }}>
        <label><span><CalendarDays aria-hidden="true" />Период</span>
          <select aria-label="Период аналитики" value={customOpen ? "custom" : filters?.period || "month"} onChange={event => {
            if (!filters) return;
            const period = event.target.value;
            setCustomOpen(period === "custom");
            if (period !== "custom") updateFilters({ ...filters, period });
          }}>{periods.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        </label>
        <label><span><Building2 aria-hidden="true" />Филиал</span>
          <select aria-label="Филиал аналитики" value={filters?.branchId || ""} onChange={event => { if (filters) updateFilters({ ...filters, branchId: event.target.value }); }}>
            <option value="">Все филиалы</option>
            {filters?.branchId && !branches.some(branch => branch.id === filters.branchId) && <option value={filters.branchId}>Выбранный филиал</option>}
            {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>
        {customOpen && <div className={styles.customDates}>
          <label>С<input aria-label="Начало периода" type="date" required value={draft.from} onChange={event => setDraft({ ...draft, from: event.target.value })} /></label>
          <label>По<input aria-label="Конец периода" type="date" required min={draft.from || undefined} value={draft.to} onChange={event => setDraft({ ...draft, to: event.target.value })} /></label>
          <button type="submit" disabled={invalidDates}>Применить</button>
        </div>}
      </form>
      {branchError && <ReportError message={branchError} label="филиалов" retry={() => { setBranchError(""); setBranchAttempt(value => value + 1); }} />}
      <div ref={tabsRef} className={styles.tabs} role="tablist" aria-label="Разделы аналитики">
        {tabs.map((item, index) => <button key={item.id} type="button" id={`analytics-tab-${item.id}`} role="tab" aria-selected={activeTab === item.id} aria-controls={`analytics-panel-${item.id}`} tabIndex={activeTab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => navigateTabs(event, index)}>{item.label}</button>)}
      </div>
      {tabs.filter(item => item.id !== activeTab).map(item => <div key={item.id} role="tabpanel" id={`analytics-panel-${item.id}`} aria-labelledby={`analytics-tab-${item.id}`} hidden />)}
      {summaryError ? <ReportError message={summaryError} label="аналитики" retry={() => { setError(null); setData(null); setAttempt(value => value + 1); }} /> : !summary ? <Loading /> : <>
        <div className={styles.periodContext}>
          <span>{periodLabel(summary.period)}<span className={styles.contextDot}> · </span>{summary.period.timezone}</span>
          <span>Сравнение: {periodLabel(summary.previousPeriod)}</span>
        </div>
        <div role="tabpanel" id={`analytics-panel-${activeTab}`} aria-labelledby={`analytics-tab-${activeTab}`} tabIndex={0} className={styles.panel}>
          {activeTab === "summary" && <>
            <div className={styles.metrics}>
              <MetricCard label="Посещения" metric={summary.metrics.visits} definition="Количество действительных посещений за выбранный период. Сумма дневных значений равна итогу." />
              <MetricCard label="Активные гости" metric={summary.metrics.activeGuests} definition="Уникальные гости с хотя бы одним посещением за выбранный период." />
              <MetricCard label="Вернувшиеся гости" metric={summary.metrics.returningGuests} definition="Уникальные гости с действительным посещением за период и действительным визитом до начала выбранного периода. Предыдущий визит может быть в любом филиале компании.">
                <span className={styles.share}>{summary.metrics.returningShare.state !== "unavailable" && summary.metrics.returningShare.value !== null ? `${number(summary.metrics.returningShare.value)}% активных гостей` : "Доля не рассчитана"}</span>
              </MetricCard>
              <MetricCard label="Новые регистрации" metric={summary.metrics.newRegistrations} definition="Созданные записи клиентов за период во всей компании. Регистрация не означает первый визит; фильтр филиала не применяется." />
            </div>
            <VisitChart data={summary} />
            {summary.metrics.activeGuests.value !== null && summary.metrics.activeGuests.value > 0 && summary.metrics.returningGuests.value !== null && <section className={styles.insight} aria-label="Итог периода">
              <div><h2>{number(summary.metrics.returningGuests.value)} из {number(summary.metrics.activeGuests.value)} активных гостей вернулись</h2><p>За выбранный период{summary.scope.type === "branch" ? " в выбранном филиале" : " по всей компании"}. Список клиентов: текущий активный сегмент, вся компания.</p></div>
              <CustomerAction />
            </section>}
          </>}
          {activeTab === "customers" && query && <><CustomerDetails data={summary} /><AudienceDetails key={query} query={query} /></>}
          {activeTab === "bonuses" && <BonusDetails data={summary} />}
          {activeTab === "sales" && query && <SalesDetails key={query} query={query} bonusLiability={summary.capabilities.bonusBalance} />}
        </div>
        <p className={styles.asOf}>Данные на <time dateTime={summary.asOf}>{new Date(summary.asOf).toLocaleString("ru-RU", { timeZone: summary.period.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time> · {summary.period.timezone}</p>
      </>}
    </div>
  </SectionShell>;
}
