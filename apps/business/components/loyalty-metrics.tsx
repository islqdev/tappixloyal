"use client";
import { useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, BarChart3, Minus } from "lucide-react";
import { api } from "@/lib/api";

// Дашборд эффективности программы. Данные приходят из /analytics/loyalty-performance:
// участник программы там — чек с customer_id, поэтому «средний чек с лояльностью
// против без неё» считается по одной таблице и величины сходятся между собой.

type Metric = { value: number; previous: number; change: number | null };
type TrendPoint = { date: string; revenue: number; visits: number };
type Performance = {
  days: number;
  revenue: Metric;
  retentionRate: Metric;
  activeMembers: Metric;
  memberCheck: number;
  guestCheck: number;
  checkUplift: number | null;
  memberReceipts: number;
  guestReceipts: number;
  trend: TrendPoint[];
  hasData: boolean;
};

const money = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const formatMoney = (value: number) => `${money.format(Math.round(value))} ₸`;

// Крупные суммы в карточке метрики сокращаются: «1,2 млн ₸» читается с одного
// взгляда, а 1 240 000 ₸ — нет, и на узкой карточке ещё и переносится.
function compactMoney(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(".", ",")} млн ₸`;
  if (value >= 100_000) return `${Math.round(value / 1000)} тыс ₸`;
  return formatMoney(value);
}

// Дельта показывается словом и стрелкой, а не только цветом: пользователь,
// не различающий цвета, должен прочитать направление.
function Delta({ change, unit = "%" }: { change: number | null; unit?: string }) {
  if (change === null) {
    return (
      <span className="apple-delta">
        <Minus aria-hidden="true" />
        Нет базы для сравнения
      </span>
    );
  }
  const rising = change > 0;
  const flat = change === 0;
  if (flat) {
    return (
      <span className="apple-delta">
        <Minus aria-hidden="true" />
        Без изменений
      </span>
    );
  }
  return (
    <span className={rising ? "apple-delta is-up" : "apple-delta is-down"}>
      {rising ? <ArrowUpRight aria-hidden="true" /> : <ArrowDownRight aria-hidden="true" />}
      {rising ? "+" : "−"}
      {Math.abs(change).toLocaleString("ru-RU")}
      {unit} к прошлому периоду
    </span>
  );
}

// Спарклайн. Точки нормализуются в координаты 0…100 по обеим осям, а сам svg
// растягивается через preserveAspectRatio="none" — так линия занимает всю
// ширину карточки на любом экране без пересчёта в JS.
function Sparkline({ trend }: { trend: TrendPoint[] }) {
  const points = trend.length > 1 ? trend : [];
  if (!points.length) return null;
  const values = points.map((p) => p.revenue);
  const peak = Math.max(...values);
  const total = values.reduce((sum, v) => sum + v, 0);
  // Плоский нулевой ряд иначе делил бы на ноль и прижимал линию к верху.
  const scale = peak > 0 ? peak : 1;
  const coordinates = points.map((point, index) => {
    const x = (index / (points.length - 1)) * 100;
    const y = 100 - (point.revenue / scale) * 100;
    return { x, y, point };
  });
  const line = coordinates.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const area = `0,100 ${line} 100,100`;
  const peakIndex = values.indexOf(peak);
  const peakPoint = coordinates[peakIndex];
  const first = points[0]?.date;
  const last = points[points.length - 1]?.date;
  const day = (iso?: string) =>
    iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) : "";

  return (
    <section className="apple-sparkline">
      <header>
        <strong>Выручка от участников программы</strong>
        <small>{points.length} дней · всего {formatMoney(total)}</small>
      </header>
      {/* Картинка дублирует то, что уже сказано текстом в шапке и подписях, поэтому
          для скринридера она скрыта, а не озвучена координатами. */}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="presentation" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="apple-sparkline-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity=".22" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <polygon className="apple-sparkline-area" points={area} />
        <polyline className="apple-sparkline-line" points={line} />
        {peak > 0 && peakPoint && (
          <circle className="apple-sparkline-peak" cx={peakPoint.x} cy={peakPoint.y} r="1.6" />
        )}
      </svg>
      <footer>
        <span>{day(first)}</span>
        {peak > 0 && <span>пик {formatMoney(peak)}</span>}
        <span>{day(last)}</span>
      </footer>
    </section>
  );
}

export function LoyaltyMetrics({ days = 30 }: { days?: number }) {
  const [data, setData] = useState<Performance | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    api<Performance>(`/analytics/loyalty-performance?days=${days}`)
      .then((result) => {
        if (active) {
          setData(result);
          setError("");
        }
      })
      // Аналитика не должна ломать экран настроек: программу настраивают и без неё.
      .catch((e) => active && setError(e instanceof Error ? e.message : "Не удалось загрузить метрики"))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [days]);

  if (loading) {
    return (
      <section className="apple-metrics" aria-busy="true">
        <div className="apple-metrics-head">
          <div>
            <h3>Эффективность программы</h3>
            <p>Загружаем данные за последние {days} дней…</p>
          </div>
        </div>
        <div className="apple-metrics-grid">
          {[0, 1, 2, 3].map((i) => (
            <article className="apple-metric is-loading" key={i}>
              <small>Метрика</small>
              <strong>0000</strong>
            </article>
          ))}
        </div>
      </section>
    );
  }

  if (error || !data) {
    return (
      <section className="apple-metrics">
        <div className="apple-metrics-head">
          <div>
            <h3>Эффективность программы</h3>
          </div>
        </div>
        <div className="apple-empty">
          <BarChart3 aria-hidden="true" />
          <strong>Метрики недоступны</strong>
          <p>{error || "Попробуйте обновить страницу позже."}</p>
        </div>
      </section>
    );
  }

  // Пустой компании честнее предложить начать, чем показать сетку нулей,
  // которую легко принять за сломанную аналитику.
  if (!data.hasData) {
    return (
      <section className="apple-metrics">
        <div className="apple-metrics-head">
          <div>
            <h3>Эффективность программы</h3>
            <p>Появится после первых чеков</p>
          </div>
        </div>
        <div className="apple-empty">
          <BarChart3 aria-hidden="true" />
          <strong>Пока нет данных за {data.days} дней</strong>
          <p>
            Метрики появятся, как только кассир отметит первые покупки. Разместите QR-код
            и подключите кассу — программа начнёт собирать статистику автоматически.
          </p>
        </div>
      </section>
    );
  }

  // Дорожки сравнения масштабируются от большего из двух чеков, поэтому
  // соотношение длин соответствует соотношению сумм. Значение безразмерное —
  // оно уходит в scaleX(), а не в width.
  const checkScale = Math.max(data.memberCheck, data.guestCheck, 1);
  const memberFill = (data.memberCheck / checkScale).toFixed(3);
  const guestFill = (data.guestCheck / checkScale).toFixed(3);

  return (
    <section className="apple-metrics">
      <div className="apple-metrics-head">
        <div>
          <h3>Эффективность программы</h3>
          <p>За последние {data.days} дней в сравнении с предыдущими {data.days}</p>
        </div>
      </div>

      <div className="apple-metrics-grid">
        <article className="apple-metric">
          <small>Выручка от лояльности</small>
          <strong>{compactMoney(data.revenue.value)}</strong>
          <Delta change={data.revenue.change} />
        </article>

        <article className="apple-metric">
          <small>Удержание клиентов</small>
          <strong>{data.retentionRate.value.toLocaleString("ru-RU")}%</strong>
          <Delta change={data.retentionRate.change} unit=" п.п." />
        </article>

        <article className="apple-metric">
          <small>Активные участники</small>
          <strong>{money.format(data.activeMembers.value)}</strong>
          <Delta change={data.activeMembers.change} />
        </article>

        <article className="apple-metric">
          <small>Средний чек</small>
          <strong>
            {data.checkUplift !== null
              ? `${data.checkUplift > 0 ? "+" : "−"}${Math.abs(data.checkUplift).toLocaleString("ru-RU")}%`
              : compactMoney(data.memberCheck)}
          </strong>
          <div className="apple-compare">
            <div className="is-member">
              <span>
                С программой <b>{formatMoney(data.memberCheck)}</b>
              </span>
              <i style={{ ["--al-fill" as string]: memberFill }} />
            </div>
            <div>
              <span>
                Без программы <b>{data.guestReceipts ? formatMoney(data.guestCheck) : "нет данных"}</b>
              </span>
              <i style={{ ["--al-fill" as string]: guestFill }} />
            </div>
          </div>
        </article>
      </div>

      <Sparkline trend={data.trend} />
    </section>
  );
}
