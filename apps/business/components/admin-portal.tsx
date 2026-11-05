"use client";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  Building2,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleDollarSign,
  Code2,
  CreditCard,
  Headphones,
  LayoutDashboard,
  LogOut,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Terminal,
  Users,
} from "lucide-react";
import { CompanyProvisioningWizard } from "./company-provisioning-wizard";
import { csrfHeaders } from "@/lib/csrf";
import { API_URL as base, logout } from "@/lib/api";
import { sessionFetch } from "@/lib/session-fetch";
import { companyStatusLabel, subscriptionStatusLabel } from "@/lib/labels";
import { ResultNotice } from "./ui-system";
import { PlatformActivity, type PlatformMode } from "./platform-activity";
import { PlatformAttention } from "./platform-attention";
import { PlatformCompanyWorkspace } from "./platform-company-workspace";
import { useActionReason } from "./use-action-reason";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import styles from "./admin-portal.module.css";
type Company = {
  id: string;
  name: string;
  slug: string;
  status: string;
  customers: number;
  plan: string;
  subscriptionStatus?: string;
  periodEndsAt?: string | null;
};
type Stats = {
  companies: number;
  customers: number;
  activeSubscriptions: number;
  monthlyRevenue: number;
  monthlyRevenueCurrency?: string;
  revenueBasis?: string;
  monthlyRevenueByCurrency?: Record<string, number>;
  monthlyRevenueExcludedSubscriptions?: number;
};
type PlatformPlan = {
  code: string;
  name: string;
  monthlyPrice: number;
  currency: string;
  status: string;
  entitlements?: { code: string; enabled: boolean; limit?: number }[];
};
type SupportSession = { id:string; companyId:string; company:string; reason:string; createdAt:string; expiresAt:string; active:boolean };
type AuditEvent = { id:number; action:string; entityType:string; requestId:string; ip:string; createdAt:string; user:string; company:string; reason?:string };
const nav = [
  ["overview", LayoutDashboard, "Обзор"],
  ["companies", Building2, "Компании"],
  ["guests", Users, "Гости"],
  ["users", Users, "Сотрудники"],
  ["visits", Activity, "Посещения"],
  ["revenue", CreditCard, "Подписки и оплаты"],
  ["orders", CircleDollarSign, "Заказы"],
  ["support", Headphones, "Поддержка"],
  ["insights", BarChart3, "Статистика"],
  ["developer", Code2, "API и логи"],
  ["settings", Settings, "Настройки"],
] as const;

function FounderOverview({
  stats,
  companies,
  onOpen,
  onShowCompanies,
}: {
  stats: Stats;
  companies: Company[];
  onOpen: (companyId: string) => void;
  onShowCompanies: () => void;
}) {
  const activeCompanies = companies.filter(company => company.status === "active").length;
  const needsAttention = companies.filter(company =>
    company.status !== "active" || !["active", "trial"].includes(company.subscriptionStatus || ""),
  ).length;
  const activeShare = stats.companies > 0 ? Math.round((activeCompanies / stats.companies) * 100) : 0;
  const leaders = [...companies]
    .sort((left, right) => right.customers - left.customers || left.name.localeCompare(right.name, "ru"))
    .slice(0, 8);
  const metrics = [
    ["Всего компаний", stats.companies, "Подключены к платформе", Building2],
    ["Активные компании", activeCompanies, "Могут работать сейчас", CheckCircle2],
    ["Гости во всех компаниях", stats.customers, "Карты в базе платформы", Users],
    ["Активные подписки", stats.activeSubscriptions, "Действуют сейчас", CreditCard],
    ["Требуют внимания", needsAttention, "Статус или доступ нужно проверить", CircleAlert],
  ] as const;

  return (
    <div className={styles.founderOverview}>
      <section className={styles.commandHero} aria-label="Краткое состояние платформы">
        <div className={styles.commandCopy}>
          <span><i aria-hidden="true" /> Данные обновлены</span>
          <h2>Платформа под контролем</h2>
          <p>Сначала проверьте доступ компаний, затем переходите к росту и подпискам.</p>
        </div>
        <div className={styles.commandFacts}>
          <div><span>Активны</span><strong>{activeShare}%</strong></div>
          <div><span>Нужна проверка</span><strong>{needsAttention.toLocaleString("ru-RU")}</strong></div>
          <button type="button" onClick={onShowCompanies}>Открыть компании <ChevronRight aria-hidden="true" /></button>
        </div>
      </section>

      <section className={styles.summary} aria-label="Состояние платформы">
        <div className={styles.sectionHeading}>
          <div>
            <span>СВОДКА</span>
            <h2>Состояние платформы</h2>
            <p>Главные показатели в одном рабочем поле</p>
          </div>
        </div>
        <div className={styles.summaryGrid}>
          {metrics.map(([label, value, hint, Icon]) => (
            <article key={label}>
              <Icon aria-hidden="true" />
              <p>{label}</p>
              <strong>{value.toLocaleString("ru-RU")}</strong>
              <small>{hint}</small>
            </article>
          ))}
        </div>
      </section>

      <section className={styles.companyLeaders} aria-label="Компании по числу гостей">
        <div className={styles.sectionHeading}>
          <div>
            <span>КОМПАНИИ</span>
            <h2>Где больше всего гостей</h2>
            <p>Тариф, доступ и размер клиентской базы в одной таблице</p>
          </div>
        </div>
        {leaders.length ? (
          <div className={styles.tableScroll}>
            <table>
              <thead><tr><th>Компания</th><th>Гости</th><th>Тариф</th><th>Доступ</th><th>Действует до</th><th><span className={styles.srOnly}>Действия</span></th></tr></thead>
              <tbody>
                {leaders.map(company => (
                  <tr key={company.id}>
                    <td><button type="button" onClick={() => onOpen(company.id)}>{company.name}</button><small>{company.slug}</small></td>
                    <td><strong>{company.customers.toLocaleString("ru-RU")}</strong></td>
                    <td>{company.plan || "Не назначен"}</td>
                    <td><span className={company.subscriptionStatus === "active" || company.subscriptionStatus === "trial" ? styles.ok : styles.warn}>{subscriptionStatusLabel(company.subscriptionStatus) || "Не указан"}</span></td>
                    <td>{company.periodEndsAt ? new Date(company.periodEndsAt).toLocaleDateString("ru-RU") : "Не указан"}</td>
                    <td><button type="button" className={styles.openCompany} onClick={() => onOpen(company.id)} aria-label={`Открыть ${company.name}`}><ChevronRight aria-hidden="true" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={styles.empty}>Компаний пока нет. Создайте первую компанию в разделе «Компании».</p>}
      </section>
    </div>
  );
}

export function AdminPortal() {
  const [view, setView] = useState("overview"),
    [stats, setStats] = useState<Stats>({
      companies: 0,
      customers: 0,
      activeSubscriptions: 0,
      monthlyRevenue: 0,
    }),
    [companies, setCompanies] = useState<Company[]>([]),
    [plans, setPlans] = useState<PlatformPlan[]>([]),
    [supportSessions, setSupportSessions] = useState<SupportSession[]>([]),
    [audit, setAudit] = useState<AuditEvent[]>([]),
    [supportCompany, setSupportCompany] = useState(""),
    [supportReason, setSupportReason] = useState(""),
    [query, setQuery] = useState(""),
    [companyPage, setCompanyPage] = useState(0),
    [open, setOpen] = useState(false),
    [selected, setSelected] = useState<Company | null>(null),
    [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null),
    [checkingSession, setCheckingSession] = useState(true),
    [authorized, setAuthorized] = useState(false);
  const [companyScope, setCompanyScope] = useState("");
  const [overviewId, setOverviewId] = useState("");
  const [mutating, setMutating] = useState(false);
  const [subscriptionPlan, setSubscriptionPlan] = useState("");
  const [subscriptionPeriod, setSubscriptionPeriod] = useState("monthly");
  const [dataVersion, setDataVersion] = useState(0);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const logoutPending = useRef(false);
  const { ask, dialog } = useActionReason();
  const modalRef = useDialogFocusTrap<HTMLElement>(selected !== null && !dialog, () => { if (!mutating) setSelected(null); });
  const activityViews = ["insights", "guests", "users", "visits"];
  const mode: PlatformMode = view === "users" ? "staff" : view === "guests" ? "guests" : view === "visits" ? "visits" : "activity";
  const changeMode = (next: PlatformMode) => setView(next === "activity" ? "insights" : next === "staff" ? "users" : next);
  const ok = (text: string) => setNotice({ text, ok: true });
  const fail = (cause: unknown, fallback: string) =>
    setNotice({ text: cause instanceof Error ? cause.message : fallback, ok: false });
  function findPlan(value: string) {
    const code = value.toLowerCase();
    return plans.find(plan => plan.code === code) || plans.find(plan => plan.name.toLowerCase() === code);
  }
  function manageCompany(company: Company | null) {
    setNotice(null);
    setSelected(company);
    const currentPlan = company ? findPlan(company.plan) : undefined;
    setSubscriptionPlan(currentPlan?.status === "active" ? currentPlan.code : "");
    setSubscriptionPeriod("monthly");
  }
  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const response = await sessionFetch(base, path, {
      ...init,
      credentials: "include",
      headers: { "Content-Type": "application/json", ...csrfHeaders("platform"), ...init.headers },
    }, "platform");
    if (response.status === 401) {
      window.location.replace("/login");
      throw new Error("Войдите в Platform Console");
    }
    const result = await response.json();
    if (!response.ok || result.success !== true) throw new Error(result.error?.message || "Ошибка");
    return result.data;
  }, []);
  async function load() {
    try {
      const [s, c, p, sessions, events] = await Promise.all([
        request("/admin/dashboard"),
        request("/admin/companies"),
        request("/admin/plans"),
        request("/admin/support-sessions"),
        request("/audit"),
      ]);
      setStats(s);
      setCompanies(c);
      setPlans(p);
      setSupportSessions(sessions);
      setAudit(events);
      setDataVersion(value => value + 1);
      setAuthorized(true);
    } catch (e) {
      fail(e, "Ошибка загрузки");
    } finally {
      setCheckingSession(false);
    }
  }
  async function createSupportSession() {
    try {
      await request("/admin/support-sessions", { method:"POST", body:JSON.stringify({ companyId:supportCompany, reason:supportReason, minutes:30 }) });
      ok("Защищённая support-сессия открыта на 30 минут. Все действия попадут в аудит.");
      setSupportReason("");
      await load();
    } catch (e) { fail(e, "Не удалось открыть support-сессию"); }
  }
  async function changeStatus(status: string) {
    if (!selected || mutating) return;
    const reason = await ask({ title: `${status === "blocked" ? "Заблокировать" : "Разблокировать"} компанию ${selected.name}?`, description: status === "blocked" ? "Сотрудники компании потеряют доступ. Данные и история сохранятся." : "Блокировка компании будет снята. Срок подписки не изменится.", confirmLabel: status === "blocked" ? "Заблокировать компанию" : "Разблокировать компанию" });
    if (!reason) return;
    setMutating(true);
    try {
      await request(`/admin/companies/${selected.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status, reason }),
      });
      ok(`${selected.name}: ${companyStatusLabel(status)}`);
      setSelected(null);
      await load();
    } catch (e) {
      fail(e, "Не удалось изменить статус");
    } finally { setMutating(false); }
  }
  async function savePlan(plan: PlatformPlan) {
    if (mutating) return;
    const reason = await ask({ title: `Сохранить тариф ${plan.name}?`, description: "Новые условия будут доступны для подключений. Действующие подписки автоматически не меняются.", confirmLabel: "Сохранить" });
    if (!reason) return;
    setMutating(true);
    try {
      await request(`/admin/plans/${plan.code}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: plan.name,
          monthlyPrice: plan.monthlyPrice,
          status: plan.status,
          reason,
        }),
      });
      ok(`Тариф ${plan.name} сохранён`);
      await load();
    } catch (e) {
      fail(e, "Не удалось сохранить тариф");
    } finally { setMutating(false); }
  }
  async function changeCompanyPlan() {
    if (!selected || mutating) return;
    const plan = plans.find((x) => x.code === subscriptionPlan && x.status === "active");
    if (!plan) return;
    const term = subscriptionPeriod === "yearly" ? "1 год" : "1 месяц";
    const price = subscriptionPeriod === "monthly" ? ` Стоимость тарифа: ${plan.monthlyPrice.toLocaleString("ru-RU")} ${plan.currency} в месяц.` : "";
    const reason = await ask({ title: `Подключить ${plan.name}?`, description: `${selected.name}: ${term} с момента подтверждения.${price} Текущая подписка будет заменена. Оплата этим действием не подтверждается.`, confirmLabel: "Подтвердить подписку" });
    if (!reason) return;
    setMutating(true);
    try {
      const result = await request(`/admin/companies/${selected.id}/subscription`, {
        method: "PATCH",
        body: JSON.stringify({
          plan: plan.name,
          status: "active",
          billingPeriod: subscriptionPeriod,
          modules: [],
          reason,
        }),
      });
      ok(`${selected.name}: ${plan.name}. ${result.periodEndsAt
        ? `Подписка активна до ${new Date(result.periodEndsAt).toLocaleDateString("ru-RU")}`
        : "Подписка обновлена"}.`);
      setSelected(null);
      await load();
    } catch (e) {
      fail(e, "Не удалось обновить подписку");
    } finally { setMutating(false); }
  }
  useEffect(() => {
    void load();
  }, []);
  const filtered = companies.filter((c) =>
    `${c.name} ${c.slug}`.toLowerCase().includes(query.toLowerCase()),
  );
  const companiesPerPage = 25;
  const companyPageCount = Math.max(1, Math.ceil(filtered.length / companiesPerPage));
  const safeCompanyPage = Math.min(companyPage, companyPageCount - 1);
  const visibleCompanies = filtered.slice(safeCompanyPage * companiesPerPage, (safeCompanyPage + 1) * companiesPerPage);
  const inactiveCompanies = companies.filter((c) => c.status !== "active").length;
  const monthlyAmounts = stats.revenueBasis === "subscription_mrr" && stats.monthlyRevenueByCurrency
    ? Object.entries(stats.monthlyRevenueByCurrency) : null;
  const operational = {
    revenue: [
      "Подписки и оплаты",
      "Расчётная стоимость действующих подписок",
      "",
    ],
    orders: [
      "Заказы NFC",
      "Изготовление, доставка и активация носителей",
      "Учёт заказов ещё не подключён",
    ],
    settings: [
      "Настройки платформы",
      "Глобальные тарифы, безопасность и правила",
      "Starter · Growth · Pro",
    ],
  }[view] as string[] | undefined;
  async function signOut() {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    setLogoutError("");
    try {
      await logout("platform");
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : "Не удалось выйти из аккаунта. Повторите попытку.");
      logoutPending.current = false;
      setLoggingOut(false);
    }
  }
  if (checkingSession) {
    return <main className="session-check" aria-busy="true" aria-live="polite"><span className="session-check-mark">T</span><strong>Проверяем доступ к Platform Console…</strong></main>;
  }
  if (!authorized) {
    return <main className="session-check session-check-error"><strong>Не удалось загрузить панель</strong><p role="alert">{notice?.text || "Повторите загрузку."}</p><div><a href="/login">Войти</a><button onClick={() => { setCheckingSession(true); setNotice(null); void load(); }}>Повторить загрузку</button></div></main>;
  }
  return (
    <div className={`platform-shell ${styles.console}`}>
      <aside>
        <div className="platform-brand">
          <span><Image src="/tappix-mark.png" alt="" aria-hidden width={26} height={26} priority /></span>
          <div>
            <strong>Tappix</strong>
            <small>Platform Console</small>
          </div>
        </div>
        <nav aria-label="Данные платформы">
          {nav.map(([id, Icon, label]) => (
            <button
              className={view === id ? "current" : ""}
              onClick={() => { setOverviewId(""); setView(id); }}
              key={id}
            >
              <Icon />
              {label}
            </button>
          ))}
        </nav>
        <button
          type="button"
          className="platform-exit"
          disabled={loggingOut}
          aria-busy={loggingOut}
          onClick={() => void signOut()}
        >
          <LogOut />
          {loggingOut ? "Выходим…" : "Выйти"}
        </button>
      </aside>
      <main>
        <header>
          <div>
            <span>FOUNDER CONSOLE</span>
            <h1>{overviewId ? (companies.find(c => c.id === overviewId)?.name || "Карточка компании") : nav.find((x) => x[0] === view)?.[2]}</h1>
            <p>Управление платформой Tappix</p>
          </div>
          <div className="platform-founder">
            <span>T</span>
            <div>
              <strong>Администратор</strong>
              <small>Управление платформой</small>
            </div>
          </div>
        </header>
        <section>
          {logoutError && <div className="ui-notice is-error" role="alert"><span>{logoutError}</span><button type="button" disabled={loggingOut} onClick={() => void signOut()}>Повторить выход</button></div>}
          {!selected && <ResultNotice notice={notice} />}
          {overviewId ? <PlatformCompanyWorkspace key={overviewId} companyId={overviewId} request={request} version={dataVersion} onBack={() => setOverviewId("")} onManage={() => manageCompany(companies.find(c => c.id === overviewId) || null)} /> : <>
          {view === "overview" && <FounderOverview stats={stats} companies={companies} onOpen={setOverviewId} onShowCompanies={() => setView("companies")} />}
          {activityViews.includes(view) && <PlatformActivity
            companies={companies} companyId={companyScope} onCompany={setCompanyScope}
            mode={mode} onMode={changeMode} request={request} version={dataVersion}
            onManage={setOverviewId}
          />}
          {view === "companies" && (
            <>
              <div className="platform-toolbar">
                <label>
                  <Search />
                  <input
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); setCompanyPage(0); }}
                    placeholder="Найти компанию или slug"
                  />
                </label>
                <button onClick={() => setOpen(true)}>
                  <Plus />
                  Создать компанию
                </button>
              </div>
              <section className="platform-card platform-table">
                <table>
                  <thead>
                    <tr>
                      <th>Компания</th>
                      <th>Slug</th>
                      <th>Гостевые карты</th>
                      <th>Тариф</th>
                      <th>Статус компании</th>
                      <th>Подписка</th>
                      <th>Действует до</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCompanies.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <button onClick={() => setOverviewId(c.id)}>{c.name}</button>
                        </td>
                        <td>{c.slug}</td>
                        <td>{c.customers}</td>
                        <td>{findPlan(c.plan)?.name || c.plan}</td>
                        <td>
                          <i className={c.status}>{companyStatusLabel(c.status)}</i>
                        </td>
                        <td>{subscriptionStatusLabel(c.subscriptionStatus) || "Нет данных"}</td>
                        <td>{c.periodEndsAt ? new Date(c.periodEndsAt).toLocaleDateString("ru-RU") : "Не указан"}</td>
                        <td>
                          <button onClick={() => manageCompany(c)}>
                            Управлять
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filtered.length === 0 && <p>Компаний не найдено.</p>}
              </section>
              {filtered.length > 0 && <nav className={styles.companyPagination} aria-label="Страницы компаний">
                <span>{safeCompanyPage * companiesPerPage + 1}–{Math.min((safeCompanyPage + 1) * companiesPerPage, filtered.length)} из {filtered.length}</span>
                <button type="button" aria-label="Предыдущая страница компаний" disabled={safeCompanyPage === 0} onClick={() => setCompanyPage(page => Math.max(0, page - 1))}><ChevronRight aria-hidden="true" /></button>
                <button type="button" aria-label="Следующая страница компаний" disabled={safeCompanyPage >= companyPageCount - 1} onClick={() => setCompanyPage(page => Math.min(companyPageCount - 1, page + 1))}><ChevronRight aria-hidden="true" /></button>
              </nav>}
              <PlatformAttention request={request} onOpen={setOverviewId} version={dataVersion} />
            </>
          )}
          {view === "support" && (
            <div className="founder-workspace">
              <div className="platform-hero"><div><span>SECURE SUPPORT</span><h2>Центр поддержки компаний</h2><p>Вход в tenant только по причине, на ограниченное время и с полным аудитом.</p></div></div>
              <div className="platform-metrics">
                <article><Headphones/><p>Активные сессии</p><strong>{supportSessions.filter(x=>x.active).length}</strong><small>Открыты сейчас</small></article>
                <article><Building2/><p>Требуют внимания</p><strong>{inactiveCompanies}</strong><small>Заблокированы или приостановлены</small></article>
                <article><ShieldCheck/><p>Журналирование</p><strong>100%</strong><small>Каждое действие записывается</small></article>
                <article><Activity/><p>История</p><strong>{supportSessions.length}</strong><small>Последние 100 сессий</small></article>
              </div>
              <div className="platform-grid">
                <section className="platform-card support-launcher"><div className="platform-card-head"><div><h2>Открыть support-сессию</h2><p>Не используйте доступ без обращения или согласованной проверки</p></div></div>
                  <label>Компания<select value={supportCompany} onChange={e=>setSupportCompany(e.target.value)}><option value="">Выберите компанию</option>{companies.filter(x=>x.status==="active").map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
                  <label>Причина доступа<textarea value={supportReason} onChange={e=>setSupportReason(e.target.value)} placeholder="Например: обращение #104 — не начислились бонусы"/></label>
                  <button disabled={!supportCompany || supportReason.trim().length<10} onClick={()=>void createSupportSession()}><ShieldCheck/>Открыть на 30 минут</button>
                </section>
                <section className="platform-card"><div className="platform-card-head"><div><h2>Последние сессии</h2><p>Кто и зачем входил в компанию</p></div></div>
                  {supportSessions.length===0 && <p className="empty-copy">Сессий ещё не было.</p>}
                  {supportSessions.slice(0,7).map(x=><div className="support-row" key={x.id}><span className={x.active?"live":""}/><div><strong>{x.company}</strong><small>{x.reason}</small></div><time>{x.active?"Активна":new Date(x.createdAt).toLocaleDateString("ru-RU")}</time></div>)}
                </section>
              </div>
            </div>
          )}
          {view === "developer" && (
            <div className="founder-workspace">
              <div className="platform-hero"><div><span>OBSERVABILITY</span><h2>API, безопасность и аудит</h2><p>Реальные HTTP-события, request ID, IP и инициатор действия.</p></div></div>
              <div className="platform-metrics"><article><Activity/><p>API</p><strong>Online</strong><small>Контур отвечает</small></article><article><Terminal/><p>Событий</p><strong>{audit.length}</strong><small>Последние записи аудита</small></article><article><Users/><p>Уникальных IP</p><strong>{new Set(audit.map(x=>x.ip).filter(Boolean)).size}</strong><small>В текущей выборке</small></article><article><ShieldCheck/><p>Трассировка</p><strong>{audit.filter(x=>x.requestId).length}</strong><small>С request ID</small></article></div>
              <section className="platform-card platform-data-table audit-table"><div className="platform-card-head"><div><h2>Журнал API и действий</h2><p>Последние 100 событий платформы</p></div></div><table><thead><tr><th>Время</th><th>Действие и причина</th><th>Пользователь</th><th>Компания</th><th>IP</th><th>Request ID</th></tr></thead><tbody>{audit.map(x=><tr key={x.id}><td>{new Date(x.createdAt).toLocaleString("ru-RU")}</td><td><code>{x.action}</code><small>{x.entityType}</small>{x.reason && <p>{x.reason}</p>}</td><td>{x.user}</td><td>{x.company}</td><td><code>{x.ip||"—"}</code></td><td><code>{x.requestId?.slice(0,12)||"—"}</code></td></tr>)}</tbody></table></section>
            </div>
          )}
          {operational && (
            <div className="platform-operational">
              <div className="platform-hero">
                <div>
                  <span>LIVE PLATFORM DATA</span>
                  <h2>{operational[0]}</h2>
                  <p>{operational[1]}</p>
                </div>
                <button onClick={() => setView("companies")}>
                  <Building2 />
                  Открыть компании
                </button>
              </div>
              <div className="platform-metrics">
                <article>
                  <Activity />
                  <p>Активные подписки</p>
                  <strong>{stats.activeSubscriptions}</strong>
                  <small>Действуют сейчас</small>
                </article>
                <article>
                  <Building2 />
                  <p>Компании</p>
                  <strong>{stats.companies}</strong>
                  <small>Всего компаний</small>
                </article>
                <article>
                  <Users />
                  <p>Клиенты</p>
                  <strong>{stats.customers}</strong>
                  <small>Во всех компаниях</small>
                </article>
                <article>
                  <CircleDollarSign />
                  <p>{view === "revenue" ? "Расчётная сумма подписок / мес." : "Контекст"}</p>
                  <strong className="metric-context">
                    {view === "revenue"
                      ? monthlyAmounts
                        ? monthlyAmounts.length
                          ? monthlyAmounts.map(([currency, amount]) => <span key={currency}>{amount.toLocaleString("ru-RU")} {currency}<br /></span>)
                          : "Нет сумм для расчёта"
                        : "Расчёт недоступен"
                      : operational[2]}
                  </strong>
                  {view === "revenue" ? <>
                    <small>Данные о полученных оплатах отсутствуют.</small>
                    {(stats.monthlyRevenueExcludedSubscriptions ?? 0) > 0 && <small>Не включены подписки с нестандартным периодом: {stats.monthlyRevenueExcludedSubscriptions}.</small>}
                  </> : <small>По текущим данным</small>}
                </article>
              </div>
              {(view === "revenue" || view === "settings") && (
                <section className="platform-plan-editor">
                  <div className="platform-card-head">
                    <div>
                      <h2>Тарифы и цены</h2>
                      <p>Изменения применяются к новым подключениям</p>
                    </div>
                  </div>
                  <div>
                    {plans.map((plan) => (
                      <article key={plan.code}>
                        <span>{plan.code.toUpperCase()}</span>
                        <label>
                          Название
                          <input
                            value={plan.name}
                            onChange={(e) =>
                              setPlans((current) =>
                                current.map((x) =>
                                  x.code === plan.code
                                    ? { ...x, name: e.target.value }
                                    : x,
                                ),
                              )
                            }
                          />
                        </label>
                        <label>
                          Цена в месяц
                          <input
                            type="number"
                            min="0"
                            value={plan.monthlyPrice}
                            onChange={(e) =>
                              setPlans((current) =>
                                current.map((x) =>
                                  x.code === plan.code
                                    ? {
                                        ...x,
                                        monthlyPrice: Number(e.target.value),
                                      }
                                    : x,
                                ),
                              )
                            }
                          />
                        </label>
                        <label>
                          Статус
                          <select
                            value={plan.status}
                            onChange={(e) =>
                              setPlans((current) =>
                                current.map((x) =>
                                  x.code === plan.code
                                    ? { ...x, status: e.target.value }
                                    : x,
                                ),
                              )
                            }
                          >
                            <option value="active">Активен</option>
                            <option value="archived">Скрыт</option>
                          </select>
                        </label>
                        <button onClick={() => void savePlan(plan)}>
                          Сохранить
                        </button>
                      </article>
                    ))}
                  </div>
                </section>
              )}
              <section className="platform-card platform-task-list">
                <div className="platform-card-head">
                  <div>
                    <h2>Рабочая область</h2>
                    <p>Компании и доступные операции</p>
                  </div>
                </div>
                {companies.slice(0, 5).map((company) => (
                  <button key={company.id} onClick={() => setOverviewId(company.id)}>
                    <span>
                      <CheckCircle2 />
                    </span>
                    <div>
                      <strong>{company.name}</strong>
                      <small>
                        {company.plan} · {companyStatusLabel(company.status)} · {company.customers}{" "}
                        клиентов
                      </small>
                    </div>
                    <ChevronRight />
                  </button>
                ))}
              </section>
            </div>
          )}
          </>}
        </section>
      </main>
      {open && (
        <CompanyProvisioningWizard
          request={request}
          onClose={() => setOpen(false)}
          onCreated={async (data) => {
            setOpen(false);
            ok(`Компания создана. Guest URL: ${data.guestUrl}`);
            await load();
          }}
        />
      )}
      {selected && (
        <div
          className="platform-company-modal"
          onMouseDown={(e) => !mutating && e.target === e.currentTarget && setSelected(null)}
        >
          <section ref={modalRef} role="dialog" aria-modal="true" aria-labelledby="admin-company-title">
            <header>
              <div>
                <small>КОМПАНИЯ</small>
                <h2 id="admin-company-title">{selected.name}</h2>
                <p>
                  {selected.slug} · {findPlan(selected.plan)?.name || selected.plan}
                </p>
              </div>
              <button disabled={mutating} onClick={() => setSelected(null)} aria-label="Закрыть">
                ×
              </button>
            </header>
            <div className="company-admin-metrics">
              <span>
                <small>Клиенты</small>
                <strong>{selected.customers}</strong>
              </span>
              <span>
                <small>Статус компании</small>
                <strong>{companyStatusLabel(selected.status)}</strong>
              </span>
              <span>
                <small>Статус подписки</small>
                <strong>{subscriptionStatusLabel(selected.subscriptionStatus) || "Нет данных"}</strong>
              </span>
              <span>
                <small>Действует до</small>
                <strong>{selected.periodEndsAt ? new Date(selected.periodEndsAt).toLocaleDateString("ru-RU") : "Не указан"}</strong>
              </span>
            </div>
            <ResultNotice notice={notice?.ok === false ? notice : null} />
            <form onSubmit={event => { event.preventDefault(); void changeCompanyPlan(); }}>
              <h3>Подписка</h3>
              <label className="company-plan-select">
                Тариф
                <select disabled={mutating} value={subscriptionPlan} onChange={event => setSubscriptionPlan(event.target.value)} required>
                  <option value="" disabled>Тариф не выбран</option>
                  {plans.filter(plan => plan.status === "active").map(plan => (
                    <option value={plan.code} key={plan.code}>
                      {plan.name} · {plan.monthlyPrice.toLocaleString("ru-RU")} {plan.currency} в месяц
                    </option>
                  ))}
                </select>
              </label>
              <label className="company-plan-select">
                Срок подписки
                <select disabled={mutating} value={subscriptionPeriod} onChange={event => setSubscriptionPeriod(event.target.value)}>
                  <option value="monthly">1 месяц</option>
                  <option value="yearly">1 год</option>
                </select>
              </label>
              <div className="company-admin-actions">
                <button type="submit" disabled={mutating || !subscriptionPlan}>
                  {selected.subscriptionStatus && ["active", "expired", "past_due"].includes(selected.subscriptionStatus) ? "Продлить подписку" : "Активировать подписку"}
                </button>
              </div>
            </form>
            <h3>Доступ компании</h3>
            <div className="company-admin-actions">
              <button disabled={mutating || selected.status === "active"} onClick={() => void changeStatus("active")}>
                Разблокировать компанию
              </button>
              <button
                className="danger"
                disabled={mutating || selected.status === "blocked"}
                onClick={() => void changeStatus("blocked")}
              >
                Заблокировать компанию
              </button>
              <button
                disabled={mutating}
                onClick={() => {
                  setOverviewId(selected.id);
                  setSelected(null);
                }}
              >
                Гости и аналитика
              </button>
            </div>
          </section>
        </div>
      )}
      {dialog}
    </div>
  );
}
