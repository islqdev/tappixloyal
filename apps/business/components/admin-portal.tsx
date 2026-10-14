"use client";
import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  Building2,
  CheckCircle2,
  ChevronRight,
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
import { API_URL as base } from "@/lib/api";
import { sessionFetch } from "@/lib/session-fetch";
import { companyStatusLabel } from "@/lib/labels";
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
};
type Stats = {
  companies: number;
  customers: number;
  activeSubscriptions: number;
  monthlyRevenue: number;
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
    [open, setOpen] = useState(false),
    [selected, setSelected] = useState<Company | null>(null),
    [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null),
    [checkingSession, setCheckingSession] = useState(true),
    [authorized, setAuthorized] = useState(false);
  const [companyScope, setCompanyScope] = useState("");
  const [overviewId, setOverviewId] = useState("");
  const [mutating, setMutating] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const { ask, dialog } = useActionReason();
  const modalRef = useDialogFocusTrap<HTMLElement>(selected !== null && !dialog, () => setSelected(null));
  const activityViews = ["overview", "insights", "guests", "users", "visits"];
  const mode: PlatformMode = view === "users" ? "staff" : view === "guests" ? "guests" : view === "visits" ? "visits" : "activity";
  const changeMode = (next: PlatformMode) => setView(next === "activity" ? "overview" : next === "staff" ? "users" : next);
  const ok = (text: string) => setNotice({ text, ok: true });
  const fail = (cause: unknown, fallback: string) =>
    setNotice({ text: cause instanceof Error ? cause.message : fallback, ok: false });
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
    const reason = await ask({ title: `${status === "blocked" ? "Заблокировать" : "Активировать"} ${selected.name}?`, description: status === "blocked" ? "Сотрудники компании потеряют доступ. Данные и история сохранятся." : "Доступ компании будет восстановлен.", confirmLabel: status === "blocked" ? "Заблокировать" : "Активировать" });
    if (!reason) return;
    setMutating(true);
    try {
      await request(`/admin/companies/${selected.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status, reason }),
      });
      ok(`${selected.name}: статус изменён на ${status}`);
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
  async function changeCompanyPlan(code: string) {
    if (!selected || mutating) return;
    const plan = plans.find((x) => x.code === code);
    if (!plan) return;
    const reason = await ask({ title: `Подключить ${plan.name}?`, description: `${selected.name}: ${plan.monthlyPrice.toLocaleString("ru-RU")} ₸ в месяц. Текущая подписка будет заменена.`, confirmLabel: "Подключить тариф" });
    if (!reason) return;
    setMutating(true);
    try {
      await request(`/admin/companies/${selected.id}/subscription`, {
        method: "PATCH",
        body: JSON.stringify({
          plan: plan.name,
          status: "active",
          amount: plan.monthlyPrice,
          billingPeriod: "monthly",
          periodEndsAt: "",
          modules: [],
          reason,
        }),
      });
      ok(`${selected.name}: подключён ${plan.name}`);
      setSelected(null);
      await load();
    } catch (e) {
      fail(e, "Не удалось сменить тариф");
    } finally { setMutating(false); }
  }
  useEffect(() => {
    void load();
  }, []);
  const filtered = companies.filter((c) =>
    `${c.name} ${c.slug}`.toLowerCase().includes(query.toLowerCase()),
  );
  const pastDue = companies.filter((c) => c.status !== "active").length;
  const operational = {
    revenue: [
      "Подписки и оплаты",
      "Выручка, тарифы и просроченные платежи",
      `${stats.monthlyRevenue.toLocaleString("ru-RU")} ₸ по активным подпискам`,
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
  if (checkingSession) {
    return <main className="session-check" aria-busy="true" aria-live="polite"><span className="session-check-mark">T</span><strong>Проверяем доступ к Platform Console…</strong></main>;
  }
  if (!authorized) {
    return <main className="session-check session-check-error"><strong>Доступ не подтверждён</strong><p>{notice?.text || "Войдите с учётной записью Platform Owner."}</p><div><a href="/login">Войти</a><button onClick={() => location.reload()}>Повторить</button></div></main>;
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
        <nav>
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
          className="platform-exit"
          onClick={async () => {
            await fetch(`${base}/auth/logout?aud=platform`, {
              method: "POST",
              credentials: "include",
              headers: csrfHeaders("platform"),
            });
            window.location.replace("/login");
          }}
        >
          <LogOut />
          Выйти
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
          <ResultNotice notice={notice} />
          {overviewId ? <PlatformCompanyWorkspace key={overviewId} companyId={overviewId} request={request} version={dataVersion} onBack={() => setOverviewId("")} onManage={() => setSelected(companies.find(c => c.id === overviewId) || null)} /> : <>
          {(view === "overview" || view === "companies") && <PlatformAttention request={request} onOpen={setOverviewId} version={dataVersion} />}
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
                    onChange={(e) => setQuery(e.target.value)}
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
                      <th>Клиенты</th>
                      <th>Тариф</th>
                      <th>Статус</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <button onClick={() => setOverviewId(c.id)}>{c.name}</button>
                        </td>
                        <td>{c.slug}</td>
                        <td>{c.customers}</td>
                        <td>{c.plan}</td>
                        <td>
                          <i className={c.status}>{companyStatusLabel(c.status)}</i>
                        </td>
                        <td>
                          <button onClick={() => setSelected(c)}>
                            Управлять
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filtered.length === 0 && <p>Компаний не найдено.</p>}
              </section>
            </>
          )}
          {view === "support" && (
            <div className="founder-workspace">
              <div className="platform-hero"><div><span>SECURE SUPPORT</span><h2>Центр поддержки компаний</h2><p>Вход в tenant только по причине, на ограниченное время и с полным аудитом.</p></div></div>
              <div className="platform-metrics">
                <article><Headphones/><p>Активные сессии</p><strong>{supportSessions.filter(x=>x.active).length}</strong><small>Открыты сейчас</small></article>
                <article><Building2/><p>Требуют внимания</p><strong>{pastDue}</strong><small>Заблокированы или приостановлены</small></article>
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
                  <small>По данным базы</small>
                </article>
                <article>
                  <Building2 />
                  <p>Компании</p>
                  <strong>{stats.companies}</strong>
                  <small>Tenant-пространства</small>
                </article>
                <article>
                  <Users />
                  <p>Клиенты</p>
                  <strong>{stats.customers}</strong>
                  <small>Во всех компаниях</small>
                </article>
                <article>
                  <CircleDollarSign />
                  <p>Контекст</p>
                  <strong className="metric-context">{operational[2]}</strong>
                  <small>По текущим данным</small>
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
          onMouseDown={(e) => e.target === e.currentTarget && setSelected(null)}
        >
          <section ref={modalRef} role="dialog" aria-modal="true" aria-labelledby="admin-company-title">
            <header>
              <div>
                <small>КОМПАНИЯ</small>
                <h2 id="admin-company-title">{selected.name}</h2>
                <p>
                  {selected.slug} · {selected.plan}
                </p>
              </div>
              <button onClick={() => setSelected(null)} aria-label="Закрыть">
                ×
              </button>
            </header>
            <div className="company-admin-metrics">
              <span>
                <small>Клиенты</small>
                <strong>{selected.customers}</strong>
              </span>
              <span>
                <small>Статус</small>
                <strong>{companyStatusLabel(selected.status)}</strong>
              </span>
            </div>
            <label className="company-plan-select">
              Тариф
              <select
                disabled={mutating}
                value={
                  plans.find(
                    (p) => p.name.toLowerCase() === selected.plan.toLowerCase() || p.code === selected.plan.toLowerCase(),
                  )?.code || ""
                }
                onChange={(e) => void changeCompanyPlan(e.target.value)}
              >
                <option value="" disabled>Тариф не выбран</option>
                {plans
                  .filter((p) => p.status === "active")
                  .map((plan) => (
                    <option value={plan.code} key={plan.code}>
                      {plan.name} · {plan.monthlyPrice.toLocaleString("ru-RU")}{" "}
                      ₸
                    </option>
                  ))}
              </select>
              <small>Смена тарифа потребует подтверждения</small>
            </label>
            <div className="company-admin-actions">
              <button disabled={mutating} onClick={() => void changeStatus("active")}>
                Активировать
              </button>
              <button
                className="danger"
                disabled={mutating}
                onClick={() => void changeStatus("blocked")}
              >
                Заблокировать
              </button>
              <button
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
