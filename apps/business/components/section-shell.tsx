"use client";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  Camera,
  Check,
  ChevronDown,
  CreditCard,
  FileText,
  Gift,
  Menu,
  LayoutDashboard,
  LogOut,
  Moon,
  Plug,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Users,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, checkApiCompatibility, logout } from "@/lib/api";
import type { ApiCompatibility } from "@/lib/api";
import { workspaceRoleLabel } from "@/lib/labels";
import { POS_INTEGRATIONS_ENABLED } from "@/lib/pos-integrations";
import { PageHeader } from "./ui-system";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";

const items: readonly (readonly [string, readonly (readonly [string, LucideIcon, string])[]])[] = [
  ["Работа", [["/", LayoutDashboard, "Обзор"], ["/customers", Users, "Клиенты"], ["/scanner", Camera, "Обслуживание"], ["/loyalty", Gift, "Программа лояльности"]]],
  ["Рост бизнеса", [["/campaigns", Send, "Рассылки"], ["/analytics", BarChart3, "Аналитика"], ["/reports", FileText, "Отчёты по клиентам"]]],
  ["Организация", [["/branches", Building2, "Филиалы"], ["/employees", Users, "Команда"], ["/devices", Smartphone, "QR и NFC"], ...(POS_INTEGRATIONS_ENABLED ? [["/integrations", Plug, "Интеграции"] as const] : [])]],
  ["Аккаунт", [["/settings", Settings, "Настройки"], ["/subscription", CreditCard, "Тариф и оплата"]]],
] as const;
const extraItems: readonly (readonly [string, LucideIcon, string])[] = [
  ["/bookings", CalendarDays, "Онлайн-запись"],
  ["/notifications", Bell, "Уведомления"],
  ["/risk-center", ShieldCheck, "Проверка операций"],
  ["/audit", FileText, "Журнал действий"],
  ["/website", LayoutDashboard, "Сайт компании"],
  ["/reviews", Users, "Отзывы"],
  ["/referrals", Users, "Рекомендации"],
  ["/files", FileText, "Файлы"],
  ["/modules", Plug, "Дополнения"],
  ["/onboarding", Check, "Настройка запуска"],
];
type Workspace = {
  id: string;
  name: string;
  slug: string;
  role: string;
  plan: string;
  current: boolean;
};
type Identity = {
  role: string;
  firstName: string;
  lastName: string;
};
type SessionContext = {
  identity: Identity;
  workspaces: Workspace[];
};

export function SectionShell({
  active,
  title,
  subtitle,
  className,
  children,
}: {
  active: string;
  title: string;
  subtitle: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const logoutPending = useRef(false);
  const [navOpen, setNavOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [unreachable, setUnreachable] = useState(false);
  const [compatibility, setCompatibility] = useState<ApiCompatibility | "checking">("checking");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [themeReady, setThemeReady] = useState(false);
  const commandTrigger = useRef<HTMLButtonElement>(null);
  const commandDialog = useDialogFocusTrap<HTMLDivElement>(commandOpen, closeCommand);
  useEffect(() => {
    api<SessionContext>("/session/context")
      .then((session) => {
        setWorkspaces(session.workspaces);
        setIdentity(session.identity);
        setUnreachable(false);
      })
      // Swallowing this used to leave the header showing a placeholder name and
      // the sidebar claiming the system was fine. Say so instead.
      .catch(() => setUnreachable(true))
      .finally(() => setCheckingSession(false));
  }, []);
  useEffect(() => {
    let active = true;
    void checkApiCompatibility().then((status) => {
      if (active) setCompatibility(status);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const saved = window.localStorage.getItem("tappix:theme");
    if (saved === "light" || saved === "dark") setTheme(saved);
    setThemeReady(true);
  }, []);
  useEffect(() => {
    if (!themeReady) return;
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("tappix:theme", theme);
  }, [theme, themeReady]);
  const fullName = identity ? [identity.firstName, identity.lastName].filter(Boolean).join(" ") : "";
  const compatibilityProblem = compatibility === "outdated" || compatibility === "unavailable";
  // The shortcut listener is bound once, so it reads the palette's state here
  // rather than from a stale closure.
  const commandOpenRef = useRef(commandOpen);
  useEffect(() => {
    commandOpenRef.current = commandOpen;
  }, [commandOpen]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen(true);
      }
      if (event.key === "Escape") {
        setNavOpen(false);
        // Only the palette's own Escape may move focus. Restoring it on every
        // Escape pulled focus to the search button out of whatever dialog the
        // page had just closed.
        if (commandOpenRef.current) closeCommand();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const current =
    workspaces.find((workspace) => workspace.current) || workspaces[0];
  // Each destination owns its selected state. Grouping service routes under
  // Settings made navigation feel as if another tab had opened.
  const selected = active;
  // Until the role is confirmed, show only the group both roles share. Rendering
  // the full owner navigation first briefly offered an employee links they
  // cannot use.
  const visibleItems = !identity ? [items[0]] : identity.role === "employee"
    ? [["Работа", [["/scanner", Camera, "Staff Mode"]]]] as const
    : items;
  const commandItems = [...visibleItems.flatMap(([, links]) => links), ...(identity?.role === "company_owner" ? extraItems : [])]
    .filter(([, , label]) => label.toLocaleLowerCase("ru-RU").includes(commandQuery.trim().toLocaleLowerCase("ru-RU")));
  function closeCommand() {
    setCommandOpen(false);
    setCommandQuery("");
    requestAnimationFrame(() => commandTrigger.current?.focus());
  }
  useEffect(() => {
    // Keep employees inside the operational surface even when they paste an
    // owner URL directly. The API remains the final authorization boundary.
    if (identity?.role === "employee" && active !== "/scanner") {
      window.location.replace("/scanner");
    }
  }, [identity, active]);
  async function switchWorkspace(id: string) {
    if (id === current?.id) {
      setMenuOpen(false);
      return;
    }
    setSwitchingWorkspace(true);
    setSwitchError("");
    try {
      await api(`/workspaces/${id}/switch`, { method: "POST" });
      // Reload all tenant-scoped state without retaining the previous workspace.
      window.location.replace("/");
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : "Не удалось сменить компанию");
      setSwitchingWorkspace(false);
    }
  }
  async function signOut() {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    setLogoutError("");
    try {
      await logout();
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : "Не удалось выйти из аккаунта. Повторите попытку.");
      logoutPending.current = false;
      setLoggingOut(false);
    }
  }
  if (checkingSession) {
    return <main className="session-check" aria-busy="true" aria-live="polite"><span className="session-check-mark">T</span><strong>Проверяем доступ…</strong></main>;
  }
  if (!identity) {
    return <main className="session-check session-check-error"><strong>Не удалось подтвердить вход</strong><p>Войдите снова или повторите проверку.</p><div><a href="/login">Войти</a><button onClick={() => location.reload()}>Повторить</button></div></main>;
  }
  return (
    <div className={`product-shell role-${identity.role}`} data-role={identity.role}>
      <a className="skip" href="#main-content">К содержанию</a>
      <aside className={`product-sidebar ${navOpen ? "is-open" : ""}`}>
        <div className="product-brand"><Image className="product-mark" src="/tappix-mark.png" alt="" aria-hidden width={90} height={90} sizes="30px" priority/><strong>Tappix</strong><button aria-label="Закрыть меню" onClick={() => setNavOpen(false)}><X/></button></div>
        <div className="workspace-control">
          <button
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <span className="workspace-logo">
              {(current?.name || "T").slice(0, 1)}
            </span>
            <span>
              <strong>{current?.name || "Tappix"}</strong>
              <small>{current?.plan || "Workspace"}</small>
            </span>
            <ChevronDown />
          </button>
          {menuOpen && (
            <div className="workspace-menu" role="menu">
              <small>Рабочие пространства</small>
              {switchError && <p role="alert">{switchError}</p>}
              {logoutError && <p role="alert">{logoutError}</p>}
              {workspaces.map((workspace) => (
                <button
                  role="menuitem"
                  key={workspace.id}
                  disabled={switchingWorkspace}
                  onClick={() => void switchWorkspace(workspace.id)}
                >
                  <span className="workspace-logo">
                    {workspace.name.slice(0, 1)}
                  </span>
                  <span>
                    <strong>{workspace.name}</strong>
                    <small>{workspaceRoleLabel(workspace.role)}</small>
                  </span>
                  {workspace.current && <i aria-label="Текущее пространство"><Check /></i>}
                </button>
              ))}
              {identity.role !== "employee" && <>
                <div className="workspace-menu-divider" />
                <Link href="/settings">
                  <Building2 />
                  Настройки компании
                </Link>
                <Link href="/employees">
                  <Users />
                  Пригласить сотрудников
                </Link>
              </>}
              <button
                type="button"
                className="workspace-logout"
                disabled={loggingOut}
                aria-busy={loggingOut}
                onClick={() => void signOut()}
              >
                <LogOut />
                {loggingOut ? "Выходим…" : "Выйти"}
              </button>
            </div>
          )}
        </div>
        <nav aria-label="Основная навигация">
          {visibleItems.map(([group, links]) => <div className="product-nav-group is-open" key={group}><span className="product-nav-label">{group}</span><div>{links.map(([href, Icon, label]) => (
            <Link aria-current={selected === href ? "page" : undefined} className={selected === href ? "current" : ""} href={href} key={href} onClick={() => setNavOpen(false)}><Icon />{label}</Link>
          ))}</div></div>)}
        </nav>
        <div className={`sidebar-meta ${unreachable || compatibilityProblem ? "is-offline" : ""}`} role="status" aria-live="polite">
          <span className={unreachable || compatibilityProblem ? "offline-dot" : compatibility === "compatible" ? "online-dot" : "pending-dot"} />
          {unreachable ? "Нет связи с сервером" : compatibility === "outdated" ? "Нужна новая версия API" : compatibility === "unavailable" ? "API недоступен" : compatibility === "compatible" ? "API доступен и совместим" : "Проверяем API…"}
        </div>
      </aside>
      <main className={`product-main ${className || ""}`.trim()}>
        <PageHeader eyebrow={current?.name || "Рабочее пространство"} title={title} subtitle={subtitle} leading={<button className="product-menu-toggle" aria-label="Открыть меню" onClick={() => setNavOpen(true)}><Menu/></button>} actions={<div className="product-user">
            <button type="button" className="product-theme-toggle" aria-label={theme === "dark" ? "Включить светлую тему" : "Включить тёмную тему"} aria-pressed={theme === "dark"} title={theme === "dark" ? "Светлая тема" : "Тёмная тема"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun aria-hidden="true"/> : <Moon aria-hidden="true"/>}</button>
            <button ref={commandTrigger} className="product-command" aria-label="Найти раздел" onClick={() => setCommandOpen(true)}><Search/><span>Найти</span><kbd>⌘ K</kbd></button>
            <Link className="header-scanner" href="/scanner"><Camera/>Сканер</Link>
            {identity && <><span>{fullName.slice(0, 1)}</span>
            <div>
              <strong>{fullName}</strong>
              <small>{identity.role === "company_owner" ? "Владелец" : "Сотрудник"}</small>
            </div></>}
            <button type="button" className="product-logout" aria-label="Выйти из аккаунта" title="Выйти из аккаунта" disabled={loggingOut} aria-busy={loggingOut} onClick={() => void signOut()}><LogOut aria-hidden="true"/><span>{loggingOut ? "Выходим…" : "Выйти"}</span></button>
          </div>}/>
        {logoutError && <div className="ui-notice is-error" role="alert"><span>{logoutError}</span><button type="button" disabled={loggingOut} onClick={() => void signOut()}>Повторить выход</button></div>}
        <section id="main-content">{children}</section>
      </main>
      {navOpen && <button className="product-nav-scrim" aria-label="Закрыть меню" onClick={() => setNavOpen(false)}/>}
      {commandOpen && <div className="command-backdrop" role="presentation" onMouseDown={closeCommand}><div ref={commandDialog} className="command-panel" role="dialog" aria-modal="true" aria-label="Быстрый переход" onMouseDown={event => event.stopPropagation()}><label><Search/><input autoFocus value={commandQuery} onChange={event => setCommandQuery(event.target.value)} placeholder="Куда перейти?" aria-label="Поиск раздела"/><kbd>Esc</kbd></label><div>{commandItems.map(([href, Icon, label]) => <Link href={href} key={href} onClick={closeCommand}><Icon/><span>{label}</span></Link>)}{!commandItems.length && <p className="command-empty">Раздел не найден</p>}</div></div></div>}
    </div>
  );
}
