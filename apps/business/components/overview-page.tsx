"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Check,
  CircleAlert,
  Gift,
  Minus,
  Nfc,
  RefreshCw,
  ScanLine,
  Send,
  Sparkles,
  TrendingUp,
  Users,
} from "lucide-react";
import { api } from "@/lib/api";
import { SectionShell } from "./section-shell";
import { OwnerAccessSummary } from "./owner-access-summary";
import baseStyles from "./overview-base.module.css";
import styles from "./overview-page.module.css";

// Обзор владельца в системе Apple HIG: бенто-сетка из плиток разного веса.
//
// Порядок плиток повторяет порядок вопросов, с которыми владелец открывает
// панель: сколько людей пришло (KPI-ряд), как это распределилось по дням
// (активность), возвращаются ли они (лояльность), нужно ли что-то делать прямо
// сейчас (внимание и рекомендация).
//
// Каждый KPI несёт собственный ряд по дням. До этой версии ряд в API был один —
// посещения, — и спарклайн под «Наградами» рисовал бы чужие данные. Ряды,
// которых API не прислал, не заменяются нулями: плоская линия на нуле — такое же
// утверждение о данных, как и любое другое, и оно было бы ложным.

type MetricSet = { visits: number; customers: number; returning: number; rewards: number };
type TrendPoint = { date: string } & Partial<MetricSet> & { value?: number };
type DashboardData = {
  period: { label: string; from: string; to: string; timezone?: string; fromDate?: string; toDate?: string };
  metrics: MetricSet;
  previous: MetricSet;
  loyalty: { repeatRate: number; redemptionRate: number; closeToReward: number; averageVisits: number };
  trend: TrendPoint[];
  customers: number;
  onboarding: Partial<Record<"program" | "reward" | "device" | "testCustomer" | "launched" | "rewardRequired", boolean>> & { loyaltyMode?: string };
};
type Branch = { id: string; name: string };

const empty: DashboardData = {
  period: { label: "30 дней", from: "", to: "" },
  metrics: { visits: 0, customers: 0, returning: 0, rewards: 0 },
  previous: { visits: 0, customers: 0, returning: 0, rewards: 0 },
  loyalty: { repeatRate: 0, redemptionRate: 0, closeToReward: 0, averageVisits: 0 },
  trend: [],
  customers: 0,
  onboarding: {},
};

const periods = [
  ["today", "Сегодня"],
  ["7d", "7 дней"],
  ["30d", "30 дней"],
  ["month", "Этот месяц"],
] as const;
type OverviewPeriod = typeof periods[number][0];
const analyticsPeriods: Record<OverviewPeriod, string> = {
  today: "today", "7d": "week", "30d": "month", month: "this_month",
};

const launchSteps = [
  ["program", "Бизнес и программа", "/onboarding"],
  ["reward", "Награда", "/loyalty"],
  ["device", "QR или NFC", "/devices"],
  ["testCustomer", "Тестовый клиент", "/scanner"],
  ["launched", "Запуск", "/loyalty"],
] as const;

const kpis = [
  { key: "visits", label: "Посещения", noun: "посещений" },
  { key: "customers", label: "Новые гости", noun: "новых гостей" },
  { key: "rewards", label: "Награды", noun: "наград" },
  { key: "returning", label: "Вернувшиеся гости", noun: "вернувшихся" },
] as const;

// Ответ API проверяется, а не принимается на веру.
//
// TypeScript описывает ожидаемую форму, но не проверяет её во время работы:
// api<DashboardData>() приводит тип, ничего не гарантируя. Пока панель и API
// выкатываются раздельно, версии расходятся — и именно так это выглядело на
// живом стенде: /dashboard старой сборки отдавал registrations/visitsToday
// вместо metrics/previous/trend, компонент читал data.metrics.visits и ронял
// весь экран в «This page couldn't load» вместо состояния ошибки.
//
// Проверяются только поля, без которых экран не собрать. trend не в их числе:
// его отсутствие уже обработано — seriesFor вернёт null и спарклайна не будет.
function isDashboard(value: unknown): value is DashboardData {
  if (!value || typeof value !== "object") return false;
  const d = value as Partial<DashboardData>;
  const set = (m: unknown): m is MetricSet =>
    !!m && typeof m === "object" &&
    (["visits", "customers", "returning", "rewards"] as const)
      .every((k) => validNumber((m as Record<string, unknown>)[k]));
  return set(d.metrics) && set(d.previous) && !!d.loyalty && typeof d.loyalty === "object"
    && !!d.period && typeof d.period.label === "string";
}

const validNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const count = (value: number) => value.toLocaleString("ru-RU");
// Date-only buckets retain their literal day; timestamp buckets use the company timezone.
const day = (iso: string, timezone = "UTC") => new Date(iso).toLocaleDateString("ru-RU", {
  day: "numeric", month: "short", timeZone: /^\d{4}-\d{2}-\d{2}$/.test(iso) ? "UTC" : timezone,
});

function dashboardCalendar(period: DashboardData["period"]) {
  if (!period.timezone || !period.fromDate || !period.toDate) return null;
  try {
    new Intl.DateTimeFormat("ru-RU", { timeZone: period.timezone });
    // fromDate/toDate are inclusive company calendar dates, not instants.
    const format = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" });
    const from = new Date(period.fromDate);
    const to = new Date(period.toDate);
    if (to < from) return null;
    return { timezone: period.timezone, label: `${period.label} · ${format.format(from)} - ${format.format(to)} · ${period.timezone}` };
  } catch {
    return null;
  }
}

// Изменение к прошлому периоду. Деление на ноль не превращается в «+100%»:
// когда сравнивать не с чем, это сказано словами, а плитка не притворяется,
// что знает динамику.
export type Change =
  | { kind: "none"; hint: string }
  | { kind: "flat"; pill: string; hint: string }
  | { kind: "up" | "down"; pill: string; hint: string };

export function changeFrom(current: number, previous: number, noun: string): Change {
  if (previous === 0) {
    return current === 0
      ? { kind: "none", hint: `За прошлый период ${noun} тоже не было` }
      : { kind: "none", hint: "За прошлый период данных нет — сравнить не с чем" };
  }
  const percent = ((current - previous) / previous) * 100;
  const rounded = Math.round(percent);
  if (rounded === 0) return { kind: "flat", pill: "0%", hint: "Без изменений к прошлому периоду" };
  const rising = rounded > 0;
  return {
    kind: rising ? "up" : "down",
    pill: `${rising ? "+" : "−"}${Math.abs(rounded)}%`,
    hint: `${rising ? "Рост" : "Снижение"} к прошлому периоду`,
  };
}

function ChangePill({ change }: { change: Change }) {
  if (change.kind === "none") return null;
  if (change.kind === "flat") {
    return (
      <span className="apple-delta is-pill">
        <Minus aria-hidden="true" />
        {change.pill}
      </span>
    );
  }
  const rising = change.kind === "up";
  return (
    <span className={`apple-delta is-pill ${rising ? "is-up" : "is-down"}`}>
      {rising ? <ArrowUpRight aria-hidden="true" /> : <ArrowDownRight aria-hidden="true" />}
      {change.pill}
    </span>
  );
}

// Ряд метрики. null означает «API этого ряда не прислал» — тогда спарклайна нет
// вовсе. Ряд из одних нулей — это данные, и он рисуется.
export function seriesFor(trend: TrendPoint[], key: keyof MetricSet): number[] | null {
  if (trend.length < 2) return null;
  const values = trend.map((point) => (key === "visits" ? point?.visits ?? point?.value : point?.[key]));
  if (values.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0)) return null;
  return values as number[];
}

// Спарклайн. Координаты нормализуются в 0…100 по обеим осям, svg растягивается
// через preserveAspectRatio="none", а толщина штриха удерживается
// vector-effect — иначе неравномерное растяжение сплющило бы линию.
function Sparkline({ values, label }: { values: number[]; label: string }) {
  const peak = Math.max(...values);
  const low = Math.min(...values);
  const span = peak - low || 1;
  const line = values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * 100;
      // 6 сверху и снизу — поля под толщину штриха, иначе линия обрезается краем.
      const y = 94 - ((value - low) / span) * 88;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  return (
    <svg
      className="apple-spark"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      focusable="false"
    >
      <polygon className="apple-spark-area" points={`0,100 ${line} 100,100`} />
      <polyline className="apple-spark-line" points={line} />
    </svg>
  );
}

function KpiTile({
  label,
  noun,
  current,
  previous,
  values,
  periodLabel,
  definition,
}: {
  label: string;
  noun: string;
  current: number;
  previous: number;
  values: number[] | null;
  periodLabel: string;
  definition?: string;
}) {
  const change = changeFrom(current, previous, noun);
  return (
    <article className="apple-tile is-kpi">
      <small title={definition}>{label}</small>
      <div className="apple-kpi-value">
        <strong>{count(current)}</strong>
        <ChangePill change={change} />
      </div>
      {values && (
        <Sparkline
          values={values}
          label={`${label} по дням за период «${periodLabel}»: от ${count(Math.min(...values))} до ${count(Math.max(...values))} в день`}
        />
      )}
      <p>{change.hint}</p>
    </article>
  );
}

function AttentionStrip({ items }: { items: { title: string; detail: string; href: string }[] }) {
  return (
    <section className={styles.attention} aria-label="Требует внимания">
      <div className={styles.attentionTitle}>
        <span><CircleAlert aria-hidden="true" /></span>
        <div>
          <small>Сейчас</small>
          <strong>{items.length ? `${items.length} ${items.length === 1 ? "действие" : "действия"}` : "Всё под контролем"}</strong>
        </div>
      </div>
      {items.length ? <div className={styles.attentionItems}>{items.map(item => (
        <Link href={item.href} key={item.title}>
          <span><strong>{item.title}</strong><small>{item.detail}</small></span>
          <ArrowRight aria-hidden="true" />
        </Link>
      ))}</div> : <p>Критичных сигналов по выбранному периоду нет.</p>}
    </section>
  );
}

function ActivityTile({ trend, periodLabel, visits, analyticsHref, timezone }: { trend: TrendPoint[]; periodLabel: string; visits: number; analyticsHref: string; timezone?: string }) {
  const valid = trend.length > 0 && trend.every((point) => {
    const value = point?.visits ?? point?.value;
    return typeof point?.date === "string" && Number.isFinite(Date.parse(point.date)) &&
      typeof value === "number" && Number.isFinite(value) && value >= 0;
  });
  const points = valid ? trend.map((point) => ({ date: point.date, value: (point.visits ?? point.value)! })) : [];
  const peak = Math.max(0, ...points.map((point) => point.value));
  const total = points.reduce((sum, point) => sum + point.value, 0);
  const available = valid && total === visits;
  const peakPoint = peak > 0 ? points.find((point) => point.value === peak) : undefined;
  // Подписи прореживаются: 30 дат подряд не читаются и переполняют плитку.
  const every = Math.max(1, Math.ceil(points.length / 8));
  return (
    <section className="apple-tile is-hero">
      <header>
        <div>
          <small>Активность клиентов</small>
          <h2>Посещения по дням</h2>
          <p>{periodLabel}</p>
        </div>
        <Link href={analyticsHref}>
          Открыть аналитику <ArrowRight aria-hidden="true" />
        </Link>
      </header>
      {!available ? (
        <div className="apple-tile-empty" role="status">
          <CircleAlert aria-hidden="true" />
          <strong>Данные графика недоступны</strong>
          <p>Не удалось получить полный ряд посещений за выбранный период.</p>
        </div>
      ) : peak > 0 ? (
        <>
          <div
            className="apple-columns"
            role="img"
            aria-label={`Посещения по дням за период «${periodLabel}»: всего ${count(total)}, пик ${count(peak)}${peakPoint ? ` — ${day(peakPoint.date, timezone)}` : ""}.`}
          >
            {points.map((point) => (
              <span key={point.date} aria-hidden="true">
                <i style={{ height: `${Math.max(2, (point.value / peak) * 100)}%` }} />
              </span>
            ))}
          </div>
          <div className="apple-columns-axis" aria-hidden="true">
            {points.map((point, index) => (
              <span key={point.date}>{index % every === 0 ? day(point.date, timezone) : ""}</span>
            ))}
          </div>
          <footer>
            <span>Всего {count(total)}</span>
            {peakPoint && (
              <span>
                Пик {count(peak)} — {day(peakPoint.date, timezone)}
              </span>
            )}
          </footer>
        </>
      ) : (
        <div className="apple-tile-empty">
          <BarChart3 aria-hidden="true" />
          <strong>За этот период посещений нет</strong>
          <p>Здесь появятся столбцы по дням, как только кассир отметит первого гостя.</p>
          <Link href="/scanner">
            Открыть Staff Mode <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      )}
    </section>
  );
}

function RetentionTile({ loyalty, companyWide }: { loyalty: DashboardData["loyalty"]; companyWide: boolean }) {
  const rows = [
    { value: validNumber(loyalty.repeatRate) ? `${loyalty.repeatRate.toFixed(0)}%` : "Нет данных", label: "Повторные клиенты · за всё время", meter: loyalty.repeatRate },
    { value: validNumber(loyalty.redemptionRate) ? `${loyalty.redemptionRate.toFixed(0)}%` : "Нет данных", label: "Наград использовано · за всё время", meter: loyalty.redemptionRate },
    { value: validNumber(loyalty.closeToReward) ? count(loyalty.closeToReward) : "Нет данных", label: "Близко к награде · сейчас", meter: null },
    { value: validNumber(loyalty.averageVisits) ? loyalty.averageVisits.toFixed(1).replace(".", ",") : "Нет данных", label: "Среднее визитов · за всё время", meter: null },
  ];
  return (
    <section className="apple-tile is-retention">
      <header>
        <div>
          <small>Лояльность</small>
          <h2>Как клиенты возвращаются</h2>
          {companyWide && <p>Показатели всей компании</p>}
        </div>
        <Gift aria-hidden="true" />
      </header>
      <div className="apple-retention-grid">
        {rows.map((row) => (
          <article key={row.label}>
            <strong>{row.value}</strong>
            <span>{row.label}</span>
            {validNumber(row.meter) && (
              <i className="apple-meter" aria-hidden="true">
                <b style={{ width: `${Math.min(100, Math.max(0, row.meter))}%` }} />
              </i>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

export function OverviewPage() {
  const [data, setData] = useState(empty);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [period, setPeriod] = useState<OverviewPeriod>("30d");
  const [branch, setBranch] = useState("");
  const [filtersReady, setFiltersReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const sync = () => {
      const params = new URLSearchParams(window.location.search);
      setPeriod(periods.find(([value]) => value === params.get("period"))?.[0] ?? "30d");
      setBranch(params.get("branch") ?? "");
      setFiltersReady(true);
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  function updateFilters(nextPeriod: OverviewPeriod, nextBranch: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("period", nextPeriod);
    if (nextBranch) url.searchParams.set("branch", nextBranch);
    else url.searchParams.delete("branch");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    setPeriod(nextPeriod);
    setBranch(nextBranch);
  }

  async function load() {
    const current = ++request.current;
    setLoading(true);
    setError("");
    try {
      const [dashboard, branchItems] = await Promise.all([
        api<DashboardData>(`/dashboard?${new URLSearchParams({ period, branch })}`),
        branches.length ? Promise.resolve(branches) : api<Branch[]>("/branches"),
      ]);
      if (current !== request.current) return;
      if (!isDashboard(dashboard)) {
        throw new Error("Сервер вернул обзор в неизвестном формате. Обновите страницу.");
      }
      // Списки и словарь приводятся здесь, а не в каждом месте чтения: null
      // из API иначе перезаписал бы значение по умолчанию из empty.
      setData({
        ...empty,
        ...dashboard,
        trend: Array.isArray(dashboard.trend) ? dashboard.trend : [],
        onboarding: dashboard.onboarding ?? {},
      });
      setBranches(Array.isArray(branchItems) ? branchItems : []);
    } catch (e) {
      if (current === request.current) setError(e instanceof Error ? e.message : "Не удалось загрузить обзор");
    } finally {
      if (current === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (!filtersReady) return;
    void load();
    return () => { request.current++; };
  }, [period, branch, filtersReady]);

  const analyticsQuery = new URLSearchParams({ period: analyticsPeriods[period] });
  if (branch) analyticsQuery.set("branchId", branch);
  const calendar = dashboardCalendar(data.period);

  const steps = launchSteps.filter(([key]) => key !== "reward" || data.onboarding.rewardRequired !== false);
  const completed = steps.filter(([key]) => data.onboarding?.[key] === true).length;
  const nextLaunchStep = steps.findIndex(([key]) => data.onboarding?.[key] !== true);
  const launched = data.onboarding?.launched === true;
  const attention = useMemo(
    () =>
      [
        data.metrics.visits === 0
          ? { title: "Нет посещений за период", detail: "Откройте Staff Mode или проверьте QR-точку", href: "/scanner" }
          : null,
        data.loyalty.closeToReward > 0
          ? {
              title: `${count(data.loyalty.closeToReward)} клиентов близки к награде`,
              detail: "Им осталось одно посещение",
              href: "/campaigns",
            }
          : null,
      ].filter(Boolean) as { title: string; detail: string; href: string }[],
    [data],
  );

  return (
    <SectionShell active="/" title="Обзор" subtitle="Клиенты, посещения и рост — всё важное в одном месте">
      <div className={`apple-overview ${baseStyles.base} ${styles.overview}`}>
        <section className={styles.commandHeader} aria-label="Быстрые действия владельца">
          <div className={styles.commandCopy}>
            <span><Sparkles aria-hidden="true" /> Рабочий обзор</span>
            <h2>Главное за выбранный период</h2>
            <p>Посещения, новые гости и задачи, которым нужно внимание сегодня.</p>
          </div>
          <nav className={styles.actions} aria-label="Действия владельца">
            <Link href="/scanner"><ScanLine aria-hidden="true" />Открыть кассу</Link>
            <Link href="/campaigns"><Send aria-hidden="true" />Результаты рассылок</Link>
          </nav>
        </section>
        <OwnerAccessSummary />
        <div className="apple-overview-filters">
          <div className="apple-overview-filter-copy">
            <strong>Показатели бизнеса</strong>
            <span>Выберите период и филиал</span>
          </div>
          <fieldset className="apple-period" role="radiogroup" aria-label="Период">
            <legend>Период</legend>
            {periods.map(([value, label]) => (
              <button
                type="button"
                key={value}
                role="radio"
                aria-checked={period === value}
                onClick={() => updateFilters(value, branch)}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <label className="apple-branch">
            <span>Филиал</span>
            <select value={branch} onChange={(event) => updateFilters(period, event.target.value)}>
              <option value="">Все филиалы</option>
              {branches.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {!loading && !error && (
          <p className="apple-tile-note" aria-label="Период показателей">
            {calendar?.label ?? `${data.period.label} · Даты и часовой пояс недоступны`}
          </p>
        )}

        {loading && (
          <div className="apple-overview-skeleton" aria-busy="true" aria-label="Загружаем обзор">
            {Array.from({ length: 4 }, (_, index) => (
              <i key={index} />
            ))}
          </div>
        )}

        {error && (
          <div className="apple-overview-error" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>
              <strong>Не удалось обновить обзор</strong>
              <small>{error}</small>
            </span>
            <button type="button" onClick={() => void load()}>
              <RefreshCw aria-hidden="true" />
              Повторить
            </button>
          </div>
        )}

        {!loading && !error && <AttentionStrip items={attention} />}

        {!loading && !error && !launched && (
          <section className="apple-tile is-launch">
            <header>
              <Sparkles aria-hidden="true" />
              <div>
                <small>Запуск Tappix</small>
                <h2>Подготовьте программу к первому гостю</h2>
                <p>
                  {completed} из {steps.length} шагов выполнено
                </p>
              </div>
              <strong>
                {completed}/{steps.length}
              </strong>
            </header>
            <ol className="apple-launch-steps">
              {steps.map(([key, label, href], index) => (
                <li key={key}>
                  <Link
                    href={href}
                    className={data.onboarding[key] === true ? "is-done" : index === nextLaunchStep ? "is-current" : ""}
                  >
                    {data.onboarding[key] === true ? <Check aria-hidden="true" /> : <b aria-hidden="true">{index + 1}</b>}
                    <span>{label}</span>
                    <ArrowRight aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ol>
            <Link className="apple-overview-cta" href={steps[nextLaunchStep]?.[2] ?? "/onboarding"}>
              Продолжить настройку <ArrowRight aria-hidden="true" />
            </Link>
          </section>
        )}

        {!loading && !error && (
          <>
          <section className="apple-bento" aria-label="Основные показатели">
            {kpis.map((kpi) => (
              <KpiTile
                key={kpi.key}
                label={branch && (kpi.key === "customers" || kpi.key === "rewards") ? `${kpi.label} · вся компания` : kpi.label}
                noun={kpi.noun}
                current={data.metrics[kpi.key]}
                previous={data.previous[kpi.key]}
                values={seriesFor(data.trend, kpi.key)}
                periodLabel={data.period.label}
                definition={kpi.key === "returning" ? "Гости с действительным посещением за период и действительным визитом до начала периода в любом филиале компании." : undefined}
              />
            ))}

          </section>
          <details className={styles.details} open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
            <summary>Подробнее о бизнесе</summary>
            <div className="apple-bento">
            <ActivityTile trend={data.trend} periodLabel={data.period.label} visits={data.metrics.visits} analyticsHref={`/analytics?${analyticsQuery}`} timezone={calendar?.timezone} />
            <RetentionTile loyalty={data.loyalty} companyWide={Boolean(branch)} />

            <section className="apple-tile is-signal">
              <header>
                <div>
                  <small>Рекомендация по данным</small>
                  <h2>{data.loyalty.closeToReward ? "Верните близких к награде" : "Продолжайте собирать данные"}</h2>
                </div>
                <Nfc aria-hidden="true" />
              </header>
              <ul className="apple-signal-list">
                <li>
                  {data.loyalty.closeToReward > 0 ? (
                    <Link href="/campaigns">
                      <TrendingUp aria-hidden="true" />
                      <span>
                        <strong>Создать кампанию</strong>
                        <small>Аудитория рассчитана по прогрессу</small>
                      </span>
                      <ArrowRight aria-hidden="true" />
                    </Link>
                  ) : (
                    <Link href="/customers">
                      <Users aria-hidden="true" />
                      <span>
                        <strong>Открыть клиентов</strong>
                        <small>Посмотреть сегменты и прогресс</small>
                      </span>
                      <ArrowRight aria-hidden="true" />
                    </Link>
                  )}
                </li>
              </ul>
            </section>
            </div>
          </details>
          </>
        )}
      </div>
    </SectionShell>
  );
}
