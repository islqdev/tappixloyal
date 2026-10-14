"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { Definition, Loading, MetricCard, ReportError, SalesHistory, number, periodLabel } from "./analytics-details";
import type { Metric, Period } from "./analytics-details";
import styles from "./analytics-page.module.css";

type AudienceReport = {
  period: Period;
  previousPeriod: Period;
  asOf: string;
  scope: { type: "branch" | "company"; branchId: string | null };
  topGuests: { customerId: string; firstName: string; lastName: string; visits: number }[];
  peakHours: { weekday: number; hour: number; visits: number }[];
  currentSegments: { scope: "company"; inactiveSince: string; frequentGuests: Metric; loyalGuests: Metric; atRiskGuests: Metric };
};
export function AudienceDetails({ query }: { query: string }) {
  const report = useReport<AudienceReport>(`/analytics/audience?${query}`);
  if (report.error) return <ReportError message={report.error} label="клиентов" retry={report.retry} />;
  if (!report.data) return <Loading label="Загружаем подробности о клиентах" />;
  const data = report.data;
  const weekdays = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
  const peak = [...data.peakHours].sort((a, b) => b.visits - a.visits || a.weekday - b.weekday || a.hour - b.hour)[0];
  return <>
    <section className={styles.detailSection}>
      <header className={styles.sectionHeading}><div><h2>Текущие сегменты</h2><p>Вся компания · на дату отчёта · независимо от выбранного периода и филиала</p></div></header>
      <div className={styles.metrics}>
        <MetricCard label="Давно не возвращались" metric={data.currentSegments.atRiskGuests} current currentLabel="45 календарных дней без визитов" definition={`Гости с хотя бы одним визитом за всю историю компании и последним посещением раньше ${new Date(data.currentSegments.inactiveSince).toLocaleDateString("ru-RU", { timeZone: data.period.timezone })}. Удалённые клиенты исключены.`} />
        <MetricCard label="Частые гости" metric={data.currentSegments.frequentGuests} current currentLabel="5+ визитов за всё время" definition="Текущие клиенты с пятью и более действительными визитами за всю историю компании. Включает постоянных гостей." />
        <MetricCard label="Постоянные гости" metric={data.currentSegments.loyalGuests} current currentLabel="10+ визитов за всё время" definition="Текущие клиенты с десятью и более действительными визитами за всю историю компании. Это часть частых гостей, а не отдельная непересекающаяся группа." />
      </div>
    </section>
    <section className={styles.detailSection}>
      <header className={styles.sectionHeading}><div><h2>Самые активные гости</h2><p>{periodLabel(data.period)} · {data.scope.type === "branch" ? "выбранный филиал" : "вся компания"}</p></div></header>
      {data.topGuests.length ? <div className={styles.tableRegion} role="region" aria-label="Самые активные гости за период" tabIndex={0}><table className={styles.table}><caption>Топ гостей по посещениям</caption><thead><tr><th scope="col">Гость</th><th scope="col">Посещения</th></tr></thead><tbody>{data.topGuests.map(guest => <tr key={guest.customerId}><th scope="row">{guest.firstName || guest.lastName ? <Link className={styles.action} href={`/customers/${encodeURIComponent(guest.customerId)}`}>{[guest.firstName, guest.lastName].filter(Boolean).join(" ")}</Link> : "Удалённый клиент"}</th><td>{number(guest.visits)}</td></tr>)}</tbody></table></div> : <p className={styles.empty}>За этот период посещений нет</p>}
    </section>
    <section className={styles.detailSection}>
      <header className={styles.sectionHeading}><div><h2>Посещения по дням недели и часам</h2><p>{data.period.timezone} · {data.scope.type === "branch" ? "выбранный филиал" : "вся компания"}</p></div></header>
      {peak ? <>
        <p className={styles.muted}>Самое посещаемое время: {weekdays[peak.weekday]}, {String(peak.hour).padStart(2, "0")}:00 · {number(peak.visits)} посещений</p>
        <div className={styles.tableRegion} role="region" aria-label="Часы посещений" tabIndex={0}><table className={styles.table}><caption>Посещения по местному времени компании</caption><thead><tr><th scope="col">День</th><th scope="col">Час</th><th scope="col">Посещения</th></tr></thead><tbody>{data.peakHours.map(bin => <tr key={`${bin.weekday}-${bin.hour}`}><th scope="row">{weekdays[bin.weekday]}</th><td>{String(bin.hour).padStart(2, "0")}:00</td><td>{number(bin.visits)}</td></tr>)}</tbody></table></div>
      </> : <p className={styles.empty}>Нет данных о времени посещений</p>}
    </section>
  </>;
}

function useReport<T>(path: string) {
  const [data, setData] = useState<{ path: string; value: T } | null>(null);
  const [error, setError] = useState<{ path: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<T>(path, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) {
        if (value) setData({ path, value });
        else setError({ path, message: "Нет данных для отчёта" });
      }
    }).catch(reason => { if (!controller.signal.aborted) setError({ path, message: reason instanceof Error ? reason.message : "Не удалось загрузить отчёт" }); });
    return () => controller.abort();
  }, [path, attempt]);
  return {
    data: data?.path === path ? data.value : null,
    error: error?.path === path ? error.message : "",
    retry: () => { setError(null); setData(null); setAttempt(value => value + 1); },
  };
}
type SalesSummary = {
  period: Period;
  previousPeriod: Period;
  asOf: string;
  scope: { type: "branch" | "company"; branchId: string | null };
  currency: string | null;
  unavailableReason: "mixed_currencies" | null;
  metrics: { revenue: Metric; transactions: Metric; averageCheck: Metric };
};
export function SalesDetails({ query, bonusLiability }: { query: string; bonusLiability: boolean }) {
  const report = useReport<SalesSummary>(`/analytics/sales-summary?${query}`);
  const [historyOpen, setHistoryOpen] = useState(false);
  return <section className={styles.detailSection}>
    {report.error ? <ReportError message={report.error} label="продаж" retry={report.retry} /> : !report.data ? <Loading label="Загружаем продажи" /> : <>
      <header className={styles.sectionHeading}><div><h2>Продажи за период</h2><p>{periodLabel(report.data.period)} · {report.data.currency || "Валюта не определена"}</p></div></header>
      {report.data.unavailableReason === "mixed_currencies" && <p className={styles.empty} role="status">Продажи в разных валютах: выручка и средний чек недоступны для сравнения.</p>}
      {report.data.metrics.transactions.value === 0 && <p className={styles.empty} role="status">За этот период продаж нет</p>}
      <div className={styles.metrics}>
        <MetricCard label="Выручка" metric={report.data.metrics.revenue} definition="Сумма завершённых продаж после скидок за период. Тестовые продажи исключены; валюты не смешиваются.">{report.data.currency && <span className={styles.muted}>{report.data.currency}</span>}</MetricCard>
        <MetricCard label="Продажи" metric={report.data.metrics.transactions} definition="Количество завершённых, не тестовых продаж за выбранный период." />
        <MetricCard label="Средний чек" metric={report.data.metrics.averageCheck} definition="Выручка, делённая на количество завершённых продаж за тот же период и в той же валюте.">{report.data.currency && <span className={styles.muted}>{report.data.currency}</span>}</MetricCard>
      </div>
      <p className={styles.asOf}>Данные продаж на <time dateTime={report.data.asOf}>{new Date(report.data.asOf).toLocaleString("ru-RU", { timeZone: report.data.period.timezone })}</time> · {report.data.period.timezone}</p>
    </>}
    <details className={styles.historical} onToggle={event => setHistoryOpen(event.currentTarget.open)}>
      <summary>История продаж и повторные покупки · вся компания</summary>
      {historyOpen && <SalesHistory />}
    </details>
    {bonusLiability && <LiabilityDisclosure />}
  </section>;
}
function LiabilityDisclosure() {
  const [open, setOpen] = useState(false);
  return <details className={styles.historical} onToggle={event => setOpen(event.currentTarget.open)}><summary>Оценка обязательств по бонусам · вся компания</summary>{open && <BonusLiability />}</details>;
}
function BonusLiability() {
  const report = useReport<{ currency: string; issued: number; active: number; redeemed: number; expired: number; liability: number; expectedRedemptionCost: number }>("/analytics/bonus-liability");
  if (report.error) return <ReportError message={report.error} label="обязательств" retry={report.retry} />;
  if (!report.data) return <Loading label="Загружаем оценку обязательств" />;
  return <section className={styles.detailSection}>
    <p className={styles.muted}>Вся компания · текущая оценка. Период и филиал сводки не применяются.</p>
    <dl className={styles.detailList}>
      <div><dt>Начислено за всё время</dt><dd>{number(report.data.issued)} б.</dd></div>
      <div><dt>Использовано за всё время</dt><dd>{number(report.data.redeemed)} б.</dd></div>
      <div><dt>Истекло за всё время</dt><dd>{number(report.data.expired)} б.</dd></div>
      <div><dt>Активный остаток</dt><dd>{number(report.data.active)} б.</dd></div>
      <div><dt>Оценка обязательств<Definition label="Оценка обязательств">Стоимость неистёкших бонусных начислений по их сохранённой денежной оценке, пропорционально оставшейся сумме бонусов.</Definition></dt><dd>{number(report.data.liability)} {report.data.currency}</dd></div>
      <div><dt>Ожидаемая стоимость погашения<Definition label="Ожидаемая стоимость погашения">Оценка обязательств, умноженная на историческую долю использованных бонусов. Это расчётная оценка, не фактические расходы.</Definition></dt><dd>{number(report.data.expectedRedemptionCost)} {report.data.currency}</dd></div>
    </dl>
  </section>;
}
