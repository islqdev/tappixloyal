"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { ArrowRight, BarChart3, Info, RefreshCw, Table2 } from "lucide-react";
import { api } from "@/lib/api";
import styles from "./analytics-page.module.css";

export type Metric = {
  value: number | null;
  previous: number | null;
  scope: "branch" | "company";
  state: "ready" | "no_data" | "unavailable";
};
export type Period = { from: string; toExclusive: string; timezone: string };
export type AnalyticsSummary = {
  period: Period;
  previousPeriod: Period;
  asOf: string;
  scope: { type: "branch" | "company"; branchId: string | null };
  capabilities: { bonusRewards: boolean; bonusBalance: boolean; sales: boolean };
  metrics: Record<"visits" | "activeGuests" | "returningGuests" | "returningShare" | "newRegistrations" | "bonusCredited" | "bonusDebited" | "rewardsRedeemed" | "bonusBalance", Metric>;
  series: { date: string; visits: number; firstVisits: number; repeatVisits: number }[];
};
export const number = (value: number) => value.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
export function dateLabel(value: string, timezone = "UTC") {
  return new Date(value).toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: timezone });
}
export function periodLabel(period: Period) {
  return `${dateLabel(period.from, period.timezone)} – ${dateLabel(new Date(Date.parse(period.toExclusive) - 1).toISOString(), period.timezone)}`;
}
export function Definition({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className={styles.definition}>
    <button type="button" aria-label={`Определение: ${label}`} title={`Определение: ${label}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}><Info aria-hidden="true" /></button>
    {open && <p id={id} className={styles.definitionText}>{children}</p>}
  </div>;
}
export function MetricCard({ label, metric, definition, children, current = false, currentLabel = "Текущий остаток" }: { label: string; metric: Metric; definition: string; children?: React.ReactNode; current?: boolean; currentLabel?: string }) {
  const usable = metric.state !== "unavailable" && metric.value !== null;
  const change = usable && metric.previous !== null && metric.previous !== 0 ? (metric.value! - metric.previous) / Math.abs(metric.previous) * 100 : null;
  return <article className={styles.metric} aria-label={label}>
    <div className={styles.metricHeading}><h2>{label}</h2><Definition label={label}>{definition}</Definition></div>
    <strong className={styles.metricValue}>{usable ? number(metric.value!) : "—"}</strong>
    {children}
    <span className={styles.scope}>{metric.scope === "company" ? "Вся компания" : "Выбранный филиал"}{current && " · Сейчас"}</span>
    <small className={styles.comparison}>
      {metric.state === "unavailable" ? "Недоступно" : current ? currentLabel : change !== null ? `${change > 0 ? "+" : ""}${number(change)}% · ранее ${number(metric.previous!)}` : metric.previous !== null ? `Ранее: ${number(metric.previous)}` : "Нет данных для сравнения"}
    </small>
    {metric.state === "no_data" && !current && <small className={styles.muted}>Нет событий за период</small>}
  </article>;
}
export function ReportError({ message, label, retry }: { message: string; label: string; retry: () => void }) {
  return <div className={styles.error} role="alert"><p>{message}</p><button type="button" aria-label={`Повторить загрузку ${label}`} onClick={retry}><RefreshCw aria-hidden="true" />Повторить</button></div>;
}
export function Loading({ label = "Загружаем аналитику" }: { label?: string }) {
  return <div className={styles.loading} role="status" aria-busy="true"><span>{label}</span><div className={styles.skeletons} aria-hidden="true">{[0, 1, 2, 3].map(value => <div key={value} />)}</div></div>;
}
export function VisitChart({ data }: { data: AnalyticsSummary }) {
  const [table, setTable] = useState(false);
  const id = useId();
  const max = Math.max(1, ...data.series.map(row => row.visits));
  const first = data.series.reduce((sum, row) => sum + row.firstVisits, 0);
  const repeat = data.series.reduce((sum, row) => sum + row.repeatVisits, 0);
  return <section className={styles.chartSection} aria-labelledby={id}>
    <header className={styles.sectionHeading}>
      <div><h2 id={id}>Динамика посещений</h2><p>{number(first)} первых · {number(repeat)} повторных</p></div>
      <div className={styles.viewToggle} role="group" aria-label="Вид динамики">
        <button type="button" aria-label="График посещений" title="График посещений" aria-pressed={!table} onClick={() => setTable(false)}><BarChart3 aria-hidden="true" /></button>
        <button type="button" aria-label="Таблица посещений" title="Таблица посещений" aria-pressed={table} onClick={() => setTable(true)}><Table2 aria-hidden="true" /></button>
      </div>
    </header>
    {data.metrics.visits.value === 0 && <p className={styles.empty} role="status">За этот период посещений нет</p>}
    {table ? <div className={styles.tableRegion} role="region" aria-label="Данные посещений" tabIndex={0}>
      <table className={styles.table}><caption>Посещения по дням</caption><thead><tr><th scope="col">Дата</th><th scope="col">Первые</th><th scope="col">Повторные</th><th scope="col">Всего</th></tr></thead>
        <tbody>{data.series.map(row => <tr key={row.date}><th scope="row">{dateLabel(row.date)}</th><td>{number(row.firstVisits)}</td><td>{number(row.repeatVisits)}</td><td>{number(row.visits)}</td></tr>)}</tbody>
      </table>
    </div> : <figure className={styles.figure}>
      <div className={styles.plot} role="img" aria-label={`Посещения по дням: ${number(first)} первых, ${number(repeat)} повторных. Максимум за день: ${number(max === 1 && !first && !repeat ? 0 : max)}.`}>
        <div className={styles.scale} aria-hidden="true"><span>{first || repeat ? number(max) : "0"}</span><span>0</span></div>
        <div className={styles.bars} aria-hidden="true">{data.series.map(row => <div className={styles.bar} key={row.date} title={`${dateLabel(row.date)}: ${row.firstVisits} первых, ${row.repeatVisits} повторных`}>
          <span className={styles.repeatBar} style={{ height: `${row.repeatVisits / max * 100}%` }} />
          <span className={styles.firstBar} style={{ height: `${row.firstVisits / max * 100}%` }} />
        </div>)}</div>
      </div>
      <figcaption className={styles.axis}><span>{dateLabel(data.period.from, data.period.timezone)}</span><span>{dateLabel(new Date(Date.parse(data.period.toExclusive) - 1).toISOString(), data.period.timezone)}</span></figcaption>
    </figure>}
    <div className={styles.legend}><span><i className={styles.firstKey} />Первые</span><span><i className={styles.repeatKey} />Повторные</span><Definition label="Первые и повторные визиты">Первый визит определяется по всей истории компании. Все следующие визиты этого гостя считаются повторными, в том числе в тот же день и в другом филиале.</Definition></div>
  </section>;
}
export function CustomerAction({ segment = "active" }: { segment?: "active" | "new" }) {
  return <Link className={styles.action} href="/customers" onClick={() => {
    // CustomersPage restores its filters from this existing handoff.
    try { sessionStorage.setItem("tappix_customer_filters", JSON.stringify({ segment, page: 1 })); } catch { /* Storage may be disabled; the customer list still opens. */ }
  }}>{segment === "new" ? "Открыть новых клиентов" : "Открыть активных клиентов"}<ArrowRight aria-hidden="true" /></Link>;
}
export function CustomerDetails({ data }: { data: AnalyticsSummary }) {
  const rows = [
    ["Активные гости", data.metrics.activeGuests, "Уникальные гости с посещением за период."],
    ["Вернувшиеся гости", data.metrics.returningGuests, "Гости с посещением за период и более ранним визитом в компании."],
    ["Новые регистрации", data.metrics.newRegistrations, "Созданные записи клиентов, независимо от посещений."],
  ] as const;
  return <section className={styles.detailSection}>
    <header className={styles.sectionHeading}><h2>Клиенты за период</h2><CustomerAction /></header>
    <dl className={styles.detailList}>{rows.map(([label, metric, definition]) => <div key={label}><dt>{label}<Definition label={label}>{definition}</Definition><small>{metric.scope === "company" ? "Вся компания" : "Выбранный филиал"}</small></dt><dd>{metric.state === "unavailable" ? "Недоступно" : metric.value === null ? "Нет данных" : number(metric.value)}</dd></div>)}</dl>
    <p className={styles.muted}>Список клиентов: текущий сегмент, вся компания.</p>
    <nav className={styles.reportLinks} aria-label="Отчёты о привлечении клиентов">
      <Link className={styles.action} href="/campaigns">Результаты рассылок<ArrowRight aria-hidden="true" /></Link>
      <Link className={styles.action} href="/referrals">Результаты рекомендаций<ArrowRight aria-hidden="true" /></Link>
      <Link className={styles.action} href="/reports">Регулярные отчёты<ArrowRight aria-hidden="true" /></Link>
    </nav>
  </section>;
}
export function BonusDetails({ data }: { data: AnalyticsSummary }) {
  return <section className={styles.detailSection} aria-label="Бонусы и награды за период">
    <div className={styles.metrics}>
      <MetricCard label="Начислено бонусов" metric={data.metrics.bonusCredited} definition="Сумма начислений в бонусном журнале за выбранный период. Все филиалы компании." />
      <MetricCard label="Списано бонусов" metric={data.metrics.bonusDebited} definition="Сумма списаний в бонусном журнале за выбранный период. Все филиалы компании." />
      <MetricCard label="Использовано наград" metric={data.metrics.rewardsRedeemed} definition="Награды с фактом использования за выбранный период. Доступные, но не использованные награды не учитываются." />
      {data.capabilities.bonusBalance && <MetricCard label="Баланс бонусов" metric={data.metrics.bonusBalance} current definition="Текущий бонусный остаток клиентов всей компании. Не зависит от периода и филиала; не является суммой в деньгах." />}
    </div>
  </section>;
}

type SalesReport = {
  currency: string;
  averageCheck: { overall: number; participants: number };
  ltv: { totalRevenue: number; average: number; median: number; customers: number };
  repeatPurchase: { windows: { days: number; repeatPurchaseRate: number }[]; averageDaysToSecondPurchase: number };
  branches: { id: string; name: string; transactions: number; revenue: number; averageCheck: number }[];
};
export function SalesHistory() {
  const [report, setReport] = useState<SalesReport | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<SalesReport>("/analytics/business", { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) {
        if (value) setReport(value);
        else setError("Нет данных о продажах");
      }
    }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить продажи"); });
    return () => controller.abort();
  }, [attempt]);
  if (error) return <ReportError message={error} label="продаж" retry={() => { setError(""); setAttempt(value => value + 1); }} />;
  if (!report) return <Loading label="Загружаем продажи" />;
  const money = (value: number) => `${number(value)} ${report.currency}`;
  return <section className={styles.detailSection}>
    <header className={styles.sectionHeading}><div><h2>Продажи</h2><p>Вся компания · за всё время. Фильтры сводки не применяются.</p></div></header>
    <dl className={styles.detailList}>
      <div><dt>Выручка участников</dt><dd>{money(report.ltv.totalRevenue)}</dd></div>
      <div><dt>Покупатели за всё время</dt><dd>{number(report.ltv.customers)}</dd></div>
      <div><dt>Средний чек</dt><dd>{money(report.averageCheck.overall)}</dd></div>
      <div><dt>Средний чек участников</dt><dd>{money(report.averageCheck.participants)}</dd></div>
      <div><dt>Исторический LTV<Definition label="Исторический LTV">Средняя накопленная выручка на покупателя за всю историю продаж; не прогноз.</Definition></dt><dd>{money(report.ltv.average)}</dd></div>
      <div><dt>Медианный LTV</dt><dd>{money(report.ltv.median)}</dd></div>
      {report.repeatPurchase.windows.map(window => <div key={window.days}><dt>Повторные покупки · последние {window.days} дней</dt><dd>{number(window.repeatPurchaseRate)}%</dd></div>)}
      <div><dt>Среднее время до второй покупки</dt><dd>{number(report.repeatPurchase.averageDaysToSecondPurchase)} дн.</dd></div>
    </dl>
    {report.branches.length > 0 && <div className={styles.tableRegion} role="region" aria-label="Продажи по филиалам" tabIndex={0}><table className={styles.table}><caption>Филиалы · за всё время</caption><thead><tr><th scope="col">Филиал</th><th scope="col">Чеки</th><th scope="col">Выручка</th></tr></thead><tbody>{report.branches.map(branch => <tr key={branch.id || branch.name}><th scope="row">{branch.name}</th><td>{number(branch.transactions)}</td><td>{money(branch.revenue)}</td></tr>)}</tbody></table></div>}
  </section>;
}
