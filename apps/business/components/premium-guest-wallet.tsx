"use client";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Coffee,
  CreditCard,
  ChevronRight,
  Copy,
  Gift,
  History,
  LogOut,
  MessageCircle,
  Moon,
  QrCode,
  RefreshCw,
  Share2,
  Settings,
  Store,
  ShieldCheck,
  Sparkles,
  Sun,
  Trophy,
  WalletCards,
  X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import Image from "next/image";
import { csrfHeaders } from "@/lib/csrf";
import { drainResponse, sessionFetch } from "@/lib/session-fetch";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import { TelegramConnect } from "./telegram-connect";
import { CustomerEmailAccess } from "./customer-email-access";
import { WalletInstall } from "./wallet-install";
import { GuestAvatarPicker } from "./guest-avatar-picker";
import { GuestCardPicker } from "./guest-card-picker";
import { GuestRewardCelebration, guestMilestone } from "./guest-reward-celebration";
import { API_URL as base, assetUrl, revokeSession, type Pagination } from "@/lib/api";
import styles from "./premium-guest-wallet.module.css";
type Profile = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  points: number;
  visits: number;
  lastVisit?: string | null;
  level: string;
  company: string;
  companySlug: string;
  logoUrl: string;
  portal: {
    primaryColor?: string;
    backgroundUrl?: string;
    logoUrl?: string;
    cardStyle?: string;
    secondaryColor?: string;
    themeMode?: string;
    loyaltyMode?: string;
    stampsTarget?: number;
    stampReward?: string;
    discountStart?: number;
    discountStep?: number;
    discountMax?: number;
    visitsPerStep?: number;
    referralBonus?: number;
  };
};
type Entry = {
  operation: string;
  amount: number;
  balanceAfter: number;
  description: string;
  createdAt: string;
};
type Wallet = {
  customerCode: string;
  level: {
    current: string;
    next: string;
    progress: number;
    remaining: number;
    nextMin: number;
  };
  loyalty: {
    mode: string;
    eligible: boolean;
    progress: number;
    remaining: number;
    target: number;
    rewardTitle: string;
    balancePoints: number;
    balanceValue: number;
    discountPercent?: number;
    completedCycles?: number;
  };
  bonusValue: number;
  bonusExpiry: { date?: string; amount: number };
  nextReward: { title: string; remaining: number; target: number };
  referralCode: string;
  referralUrl: string;
};
type CustomerReward = {
  id: string;
  name: string;
  description: string;
  status: "available" | "reserved" | "redeemed" | "expired" | "cancelled";
  issuedAt: string;
  expiresAt?: string;
  redeemedAt?: string;
};
const guestFetch = (url: string, init?: RequestInit) =>
  fetch(url, {
    ...init,
    credentials: "include",
    headers: { ...csrfHeaders("guest"), ...init?.headers },
  });
const COMPANY_KEY = "tappix_guest_company";
function remainingVisits(count: number) {
  const form = new Intl.PluralRules("ru").select(count);
  return `Ещё ${count} ${form === "one" ? "посещение" : form === "few" ? "посещения" : "посещений"}`;
}
function walletError(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (code === "OTP_INVALID") return "Неверный или истёкший код. Проверьте код или запросите новый.";
  if (code === "429")
    return "Слишком много попыток. Попробуйте через минуту.";
  if (code === "VALIDATION_ERROR") return "Укажите компанию и корректный телефон.";
  return "Вход через Telegram временно недоступен. Повторите попытку позже или войдите по подтверждённому email.";
}

export function PremiumGuestWallet() {
  const [profile, setProfile] = useState<Profile | null>(null),
    [wallet, setWallet] = useState<Wallet | null>(null),
    [history, setHistory] = useState<Entry[]>([]),
    [rewards, setRewards] = useState<CustomerReward[]>([]),
    [activeRewards, setActiveRewards] = useState<CustomerReward[]>([]),
    [rewardsCheckedAt, setRewardsCheckedAt] = useState(0),
    [authenticated, setAuthenticated] = useState(false),
    [mode, setMode] = useState<"telegram" | "code">("telegram"),
    [identity, setIdentity] = useState({ company: "", phone: "" }),
    [message, setMessage] = useState(""),
    [loginBusy, setLoginBusy] = useState(false),
    [initializing, setInitializing] = useState(true),
    [loadFailed, setLoadFailed] = useState(false),
    [tab, setTab] = useState<"home" | "rewards" | "history" | "settings">("home"),
    [cashierOpen, setCashierOpen] = useState(false);
  const [pages, setPages] = useState<Record<"rewards" | "history" | "active", { pagination?: Pagination; loading: boolean; error: string }>>({rewards:{loading:false,error:""},history:{loading:false,error:""},active:{loading:false,error:""}});
  const pageRequests = useRef<Partial<Record<"rewards" | "history" | "active", AbortController>>>({});
  async function loadPage(kind: "rewards" | "history" | "active") {
    if (loadingRequest.current || pageRequests.current[kind]) return;
    const cursor=pages[kind].pagination?.nextCursor;
    if (!cursor) return;
    const controller=new AbortController();
    pageRequests.current[kind]=controller;
    setPages(current=>({...current,[kind]:{...current[kind],loading:true,error:""}}));
    try {
      const path=kind==="active" ? `/customer/rewards?status=available%7Creserved&cursor=${encodeURIComponent(cursor)}` : `/customer/${kind}?cursor=${encodeURIComponent(cursor)}`;
      const response=await sessionFetch(base,path,{signal:controller.signal},"guest");
      if (response.status===401) {
        await drainResponse(response);
        if (!controller.signal.aborted) {setAuthenticated(false);setProfile(null);setWallet(null);}
        return;
      }
      const result=await response.json();
      if (!response.ok || result?.success!==true || !Array.isArray(result.data)) throw new Error("Не удалось загрузить страницу");
      if (controller.signal.aborted) return;
      if (kind==="rewards") setRewards(current=>[...current,...result.data]);
      else if (kind==="active") setActiveRewards(current=>[...current,...result.data]);
      else setHistory(current=>[...current,...result.data]);
      setPages(current=>({...current,[kind]:{pagination:result.meta?.pagination,loading:false,error:""}}));
    } catch {
      if (!controller.signal.aborted) setPages(current=>({...current,[kind]:{...current[kind],loading:false,error:"Не удалось загрузить страницу"}}));
    } finally {
      if (pageRequests.current[kind]===controller) delete pageRequests.current[kind];
    }
  }
  function pageControl(kind: "rewards" | "history" | "active") {
    const page=pages[kind];
    return <>{page.error && <p role="alert">{page.error}</p>}{(page.loading || page.error || (page.pagination?.hasMore && page.pagination.nextCursor)) && <button type="button" disabled={page.loading} aria-busy={page.loading} onClick={()=>void loadPage(kind)}>{page.loading ? "Загрузка…" : page.error ? `Повторить загрузку ${kind==="rewards" ? "наград" : kind==="active" ? "доступных наград" : "истории"}` : `Показать ещё ${kind==="rewards" ? "награды" : kind==="active" ? "доступные награды" : "историю"}`}</button>}</>;
  }
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const logoutPending = useRef(false);
  const loadingRequest = useRef<AbortController | null>(null);
  const refreshQueued = useRef(false);
  useEffect(() => {
    const inherited = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    try {
      const saved = localStorage.getItem("tappix:guest-theme");
      setTheme(saved === "dark" || saved === "light" ? saved : inherited);
    } catch { setTheme(inherited); }
  }, []);
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try { localStorage.setItem("tappix:guest-theme", next); } catch { /* The in-memory preference still works. */ }
  }
  const load = useCallback(async function refreshWallet(background = false) {
    if (loadingRequest.current) {
      if (background) refreshQueued.current = true;
      return;
    }
    Object.values(pageRequests.current).forEach(request=>request.abort());
    pageRequests.current={};
    setPages(current=>({rewards:{...current.rewards,loading:false},history:{...current.history,loading:false},active:{...current.active,loading:false}}));
    const controller = new AbortController();
    loadingRequest.current = controller;
    if (!background) {
      setInitializing(true);
      setLoadFailed(false);
    }
    try {
      const results = await Promise.allSettled([
        sessionFetch(base, "/customer/me", { signal: controller.signal }, "guest"),
        sessionFetch(base, "/customer/wallet", { signal: controller.signal }, "guest"),
        sessionFetch(base, "/customer/history", { signal: controller.signal }, "guest"),
        sessionFetch(base, "/customer/rewards", { signal: controller.signal }, "guest"),
        sessionFetch(base, "/customer/rewards?status=available%7Creserved", { signal: controller.signal }, "guest"),
      ]);
      if (controller.signal.aborted) return;
      // A transport failure must not hide a confirmed authentication failure.
      if (results.some(result => result.status === "fulfilled" && result.value.status === 401)) {
        await Promise.all(results.map(result => result.status === "fulfilled"
          ? drainResponse(result.value)
          : Promise.resolve()));
        if (controller.signal.aborted) return;
        refreshQueued.current = false;
        setAuthenticated(false);
        setProfile(null);
        setWallet(null);
        return;
      }
      const responses = results.map(result => {
        if (result.status === "rejected") throw result.reason;
        if (!result.value.ok) throw new Error("Wallet request failed");
        return result.value;
      });
      const [p, w, a, rewardData, activeData] = await Promise.all(responses.map(response => response.json()));
      if (controller.signal.aborted) return;
      if (![p, w, a, rewardData, activeData].every(result => result?.success === true)
        || !p.data?.portal || !w.data?.loyalty || !w.data?.level || !w.data?.nextReward
        || !Array.isArray(a.data) || !Array.isArray(rewardData.data) || !Array.isArray(activeData.data)) {
        throw new Error("Incomplete wallet response");
      }
      setAuthenticated(true);
      setProfile(p.data);
      setWallet(w.data);
      setHistory(a.data);
      setRewards(rewardData.data);
      setActiveRewards(activeData.data);
      setPages({rewards:{pagination:rewardData.meta?.pagination,loading:false,error:""},history:{pagination:a.meta?.pagination,loading:false,error:""},active:{pagination:activeData.meta?.pagination,loading:false,error:""}});
      setRefreshFailed(false);
      try {
        if (p.data.companySlug) localStorage.setItem(COMPANY_KEY, p.data.companySlug);
      } catch { /* The card remains usable without persistent browser storage. */ }
    } catch {
      if (!controller.signal.aborted) {
        if (background) setRefreshFailed(true);
        else setLoadFailed(true);
      }
    } finally {
      if (loadingRequest.current === controller) {
        loadingRequest.current = null;
        if (!background) setInitializing(false);
        if (refreshQueued.current) {
          refreshQueued.current = false;
          void refreshWallet(true);
        }
      }
    }
  }, []);
  useEffect(() => {
    setRewardsCheckedAt(Date.now());
  }, [rewards, activeRewards]);
  function closeCashier() {
    setCashierOpen(false);
    void load(true);
  }
  const cashierDialog = useDialogFocusTrap<HTMLDivElement>(cashierOpen, closeCashier);
  useEffect(() => {
    void load();
    return () => {
      Object.values(pageRequests.current).forEach(request=>request.abort());
      loadingRequest.current?.abort();
      loadingRequest.current = null;
      refreshQueued.current = false;
    };
  }, [load]);
  useEffect(() => {
    if (!authenticated) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    // Only poll while the guest is presenting their QR to a staff member.
    const interval = cashierOpen ? window.setInterval(refresh, 10_000) : undefined;
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, [authenticated, cashierOpen, load]);
  // Which company's card this is. The slug used to be hardcoded, so a returning
  // guest of any other company could never sign back in.
  useEffect(() => {
    const slug =
      new URLSearchParams(window.location.search).get("company") ||
      localStorage.getItem(COMPANY_KEY) ||
      "";
    if (slug) setIdentity((current) => ({ ...current, company: slug }));
  }, []);
  function accept() {
    void load();
  }
  async function requestOtp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setMessage("");
    try {
      const value = Object.fromEntries(new FormData(e.currentTarget)) as {
        company: string;
        phone: string;
      };
      const response = await fetch(`${base}/customer/otp/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      const r = await response.json();
      if (!response.ok || r?.success !== true) throw new Error(response.status === 429 ? "429" : r?.error?.code);
      setIdentity(value);
      setMode("code");
    } catch (error) {
      setMessage(walletError(error));
    } finally {
      setLoginBusy(false);
    }
  }
  async function verify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setMessage("");
    try {
      const code = String(new FormData(e.currentTarget).get("code"));
      const response = await guestFetch(`${base}/customer/otp/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...identity, code }),
      });
      const r = await response.json();
      if (!response.ok || r?.success !== true || r.data?.authenticated !== true) throw new Error(response.status === 429 ? "429" : r?.error?.code);
      accept();
    } catch (error) {
      setMessage(walletError(error));
    } finally {
      setLoginBusy(false);
    }
  }
  async function signOut() {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    setLogoutError("");
    try {
      await revokeSession("guest");
      // A wallet refresh started before logout must not restore the old session.
      refreshQueued.current = false;
      Object.values(pageRequests.current).forEach(request=>request.abort());
      loadingRequest.current?.abort();
      setAuthenticated(false);
      setProfile(null);
      setWallet(null);
      setHistory([]);
      setRewards([]);
      setActiveRewards([]);
      setCashierOpen(false);
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : "Не удалось выйти из аккаунта. Повторите попытку.");
    } finally {
      logoutPending.current = false;
      setLoggingOut(false);
    }
  }
  const grouped = useMemo(
    () =>
      history.reduce<Record<string, Entry[]>>((all, item) => {
        const date = new Date(item.createdAt).toLocaleDateString("ru-RU", {
          day: "numeric",
          month: "long",
        });
        (all[date] ??= []).push(item);
        return all;
      }, {}),
    [history],
  );
  if (initializing)
    return (
      <main
        className="wallet-loading"
        aria-busy="true"
        aria-label="Загрузка карты"
      >
        <div />
        <span />
        <span />
      </main>
    );
  if (loadFailed)
    return (
      <main className="premium-auth">
        <div className="premium-auth-brand">
          <span><WalletCards /></span>
          <strong>Tappix Wallet</strong>
        </div>
        <form onSubmit={event => { event.preventDefault(); void load(); }}>
          <h1 role="alert">Не удалось загрузить карту</h1>
          <p>Проверьте соединение и попробуйте ещё раз.</p>
          <button type="submit"><RefreshCw aria-hidden="true" />Повторить</button>
          <a href="/customer">Вернуться к основной карте</a>
        </form>
      </main>
    );
  if (!authenticated || !profile || !wallet)
    return (
      <GuestLogin
        mode={mode}
        setMode={setMode}
        identity={identity}
        message={message}
        busy={loginBusy}
        requestOtp={requestOtp}
        onAuthenticated={accept}
        verify={verify}
      />
    );
  const primary = profile.portal.primaryColor || "#6352ee",
    mechanic = wallet.loyalty.mode,
    stampTarget = wallet.loyalty.target,
    stamps = wallet.loyalty.progress,
    remaining = wallet.loyalty.remaining,
    reward = wallet.loyalty.rewardTitle,
    discount = wallet.loyalty.discountPercent || 0,
    discountMax = wallet.loyalty.target;
  const usableRewards = [...new Map([...activeRewards,...rewards].map(item=>[item.id,item])).values()]
    .filter(item => (item.status === "available" || item.status === "reserved")
      && (!item.expiresAt || Date.parse(item.expiresAt) > rewardsCheckedAt))
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "available" ? -1 : 1;
      return (a.expiresAt ? Date.parse(a.expiresAt) : Infinity)
        - (b.expiresAt ? Date.parse(b.expiresAt) : Infinity);
    });
  const nearestReward = usableRewards[0];
  // nextReward is a legacy, generic visit milestone, not a configured reward.
  const upcomingReward = mechanic === "stamps" && stampTarget > 0 && reward.trim()
    && !nearestReward
    && (remaining > 0 || wallet.loyalty.eligible)
    ? { title: reward, detail: wallet.loyalty.eligible && remaining === 0
      ? "Награда доступна. Покажите карту сотруднику"
      : remaining === 1 ? "Остался 1 визит" : `Осталось ${remaining} посещений` }
    : null;
  const restartedStampCycle = mechanic === "stamps"
    && (wallet.loyalty.completedCycles ?? 0) > 0
    && stamps === 0
    && !wallet.loyalty.eligible;
  const latestVisit = profile.lastVisit && Number.isFinite(Date.parse(profile.lastVisit)) ? new Date(profile.lastVisit) : null;
  const BusinessIcon = /коф|coffee/i.test(profile.company) ? Coffee : Store;
  // Tenant brand colors can be pale; use readable ink on solid cards.
  const rgb = /^#[\da-f]{6}$/i.test(primary) ? [1, 3, 5].map(offset => parseInt(primary.slice(offset, offset + 2), 16) / 255) : [0.39, 0.32, 0.93];
  const luminance = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const cardInk = profile.portal.backgroundUrl || luminance < 0.179 ? "#ffffff" : "#111214";
  return (
    <main
      className={`customer-app wallet-redesign-v11 ${styles.wallet}`}
      data-wallet-theme={theme}
      style={{ "--customer-brand": primary, "--wallet-card-ink": cardInk } as React.CSSProperties}
    >
      <header className="customer-header">
        <div className={styles.tappixBrand}>
          <Image src="/tappix-mark.png" alt="" width={32} height={32} />
          <strong>Tappix</strong>
        </div>
        <span className={styles.headerCaption}>Карта гостя</span>
        <div className={styles.headerActions}>
        <button type="button" onClick={toggleTheme} aria-label={theme === "dark" ? "Включить светлую тему" : "Включить тёмную тему"}>
          {theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </button>
        <button
          aria-label="Настройки карты"
          title="Настройки карты"
          aria-current={tab === "settings" ? "page" : undefined}
          onClick={() => setTab("settings")}
        >
          <Settings aria-hidden="true" />
        </button>
        </div>
      </header>
      <GuestCardPicker key={profile.id} current={profile.id} />
      {logoutError && <div className={styles.refreshNotice} role="alert">
        <span>{logoutError}</span>
        <button type="button" disabled={loggingOut} onClick={() => void signOut()}><LogOut aria-hidden="true" size={18} />Повторить выход</button>
      </div>}
      {refreshFailed && <div className={styles.refreshNotice} role="status">
        <span>Не удалось обновить карту. Показаны последние загруженные данные.</span>
        <button type="button" onClick={() => void load(true)}><RefreshCw aria-hidden="true" size={18} />Повторить</button>
      </div>}
      <GuestRewardCelebration
        account={`${profile.companySlug}:${profile.id || wallet.customerCode}`}
        milestone={guestMilestone({ mode: mechanic, target: stampTarget, visits: profile.visits, progress: stamps, eligible: wallet.loyalty.eligible, reward })}
        active={tab === "home" && !cashierOpen && !refreshFailed}
      />
      <div className="customer-screen" key={tab}>
        {tab === "home" && (
          <>
            <div className={styles.greeting}>
              <div><span>Добрый день</span><strong>{profile.firstName}</strong></div>
              <GuestAvatarPicker key={`${profile.companySlug}:${profile.id || wallet.customerCode}`} accountKey={`${profile.companySlug}:${profile.id || wallet.customerCode}`} initial={profile.firstName?.slice(0, 1)} />
            </div>
            <section className={`customer-hero mode-${mechanic}`} style={profile.portal.backgroundUrl ? {
              backgroundImage: `linear-gradient(#000a, #000b), url("${assetUrl(profile.portal.backgroundUrl)}")`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            } : undefined}>
              <div className={styles.cardBrand}>
                {profile.portal.logoUrl || profile.logoUrl ? <span className="customer-logo"><Image src={assetUrl(profile.portal.logoUrl || profile.logoUrl)} alt="" width={24} height={24} unoptimized /></span> : <BusinessIcon size={22} aria-hidden="true" />}
                <span>{profile.company}</span>
              </div>
              {mechanic === "stamps" ? (
                <>
                  <p>Ваша следующая награда</p>
                  <h1>{reward.trim() || "Карта посещений"}</h1>
                  <span className={styles.cardProgress}>{remaining > 0 ? remainingVisits(remaining) : wallet.loyalty.eligible ? "Награда доступна" : `${stamps} из ${stampTarget} посещений`}</span>
                  {restartedStampCycle && <div className={styles.cycleNotice} role="status">
                    <strong>Награда получена</strong>
                    <span>Новый цикл начат автоматически</span>
                    <span>Ещё {remaining} посещений до следующей награды</span>
                  </div>}
                  <div
                    className="customer-stamps"
                    style={{ gridTemplateColumns: `repeat(${Math.max(4, Math.min(6, stampTarget))}, minmax(0, 1fr))` }}
                    role="img"
                    aria-label={`${stamps} из ${stampTarget} посещений`}
                  >
                    {Array.from({ length: stampTarget }, (_, i) => (
                      <span className={i < stamps ? "filled" : ""} key={`${i}:${i < stamps}`}
                        style={{ "--stamp-delay": `${Math.min(i, 3) * 45}ms` } as React.CSSProperties}>
                        {i < stamps ? <Check aria-hidden="true" /> : i === stampTarget - 1 ? <Gift aria-hidden="true" /> : i + 1}
                      </span>
                    ))}
                  </div>
                </>
              ) : mechanic === "tier" ? (
                <>
                  <p>Ваш уровень</p>
                  <h1>{wallet.level.current}</h1>
                  <div className="customer-progress">
                    <i style={{ width: `${wallet.level.progress}%` }} />
                  </div>
                  <div className="customer-hero-reward">
                    <Trophy />
                    <span>
                      {wallet.level.next === wallet.level.current ? (
                        <strong>Максимальный уровень</strong>
                      ) : (
                        <>
                          <small>До уровня {wallet.level.next}</small>
                          <strong>Ещё {wallet.level.remaining.toLocaleString("ru-RU")} бонусов</strong>
                        </>
                      )}
                    </span>
                  </div>
                </>
              ) : mechanic === "discount" ? (
                <>
                  <p>Ваша скидка</p>
                  <h1>{discount}%</h1>
                  <div className="customer-progress">
                    <i
                      style={{ width: `${discountMax > 0 ? Math.min(100, (discount / discountMax) * 100) : 0}%` }}
                    />
                  </div>
                  <div className="customer-hero-reward">
                    <Sparkles />
                    <span>
                      <small>Максимальная скидка</small>
                      <strong>{discountMax}%</strong>
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <p>Ваш баланс</p>
                  <h1>
                    {Math.round(
                      wallet.bonusValue ?? 0,
                    ).toLocaleString("ru-RU")}{" "}
                    ₸
                  </h1>
                  <span className="customer-bonus-caption">
                    {profile.points.toLocaleString("ru-RU")} бонусов
                  </span>
                  {wallet.bonusExpiry?.date ? (
                    <div className="customer-expiry">
                      {wallet.bonusExpiry.amount} бонусов сгорят{" "}
                      {new Date(wallet.bonusExpiry.date).toLocaleDateString(
                        "ru-RU",
                        { day: "numeric", month: "long" },
                      )}
                    </div>
                  ) : (
                    <div className="customer-no-expiry">
                      <Check />
                      Бонусы не сгорают
                    </div>
                  )}
                </>
              )}
            </section>
              <section className={styles.nearestReward} aria-label="Ближайшая награда">
                <Gift aria-hidden="true" />
                <div>
                  {nearestReward && <small>{nearestReward.status === "reserved" ? "Зарезервирована" : "Награда доступна"}</small>}
                  <h2>{nearestReward?.name || (upcomingReward ? "Ваша награда" : "Наград пока нет")}</h2>
                  <p>{nearestReward
                    ? nearestReward.expiresAt
                      ? `Используйте до ${new Date(nearestReward.expiresAt).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}`
                      : "Покажите карту сотруднику"
                    : upcomingReward ? `${upcomingReward.title} после ${stampTarget}-го визита` : "Здесь появятся ваши подарки"}</p>
                  {upcomingReward && wallet.loyalty.eligible && <p>{upcomingReward.detail}</p>}
                </div>
                <button type="button" aria-label="Награды" title="Все награды" onClick={() => setTab("rewards")}><ChevronRight aria-hidden="true" /></button>
              </section>
            <section className={styles.recent} aria-label="Последний визит">
              <header><h2>Последний визит</h2><button type="button" aria-label="Вся история" title="Вся история" onClick={() => setTab("history")}><ChevronRight size={20} aria-hidden="true" /></button></header>
              {latestVisit ? <div className={styles.recentRow}>
                <span><Check size={23} aria-hidden="true" /></span>
                <div><strong>Визит отмечен</strong><small>{latestVisit.toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}</small></div>
                <b>+1</b>
              </div> : <p>Ваш первый визит ещё впереди</p>}
              {mechanic === "stamps" && <small className={styles.visitProgress}>{stamps} из {stampTarget} посещений</small>}
            </section>
          </>
        )}
        {tab === "settings" && <section className={styles.settings}>
            <div><h1>Настройки карты</h1><p>{profile.company}</p></div>
            <TelegramConnect />
            <CustomerEmailAccess />
            <WalletInstall />
            {wallet.level.next && wallet.level.next !== wallet.level.current && (
              <section className="customer-level">
                <header>
                  <span>
                    <Trophy />
                  </span>
                  <div>
                    <small>ВАШ УРОВЕНЬ</small>
                    <h2>{wallet.level.current}</h2>
                  </div>
                  <b>
                    {wallet.level.remaining} бонусов до {wallet.level.next}
                  </b>
                </header>
                <div>
                  <i style={{ width: `${wallet.level.progress}%` }} />
                </div>
                <small>
                  {profile.points} / {wallet.level.nextMin}
                </small>
              </section>
            )}
            <button
              className="customer-referral"
              onClick={() =>
                navigator.share?.({
                  title: `Присоединяйтесь к ${profile.company}`,
                  url: wallet.referralUrl,
                })
              }
            >
              <Share2 />
              <span>
                <strong>Пригласить друга</strong>
                <small>Поделиться персональной ссылкой</small>
              </span>
              <ChevronRight />
            </button>
            <button className={styles.settingsAction} type="button" onClick={() => navigator.share?.({ title: `Карта ${profile.company}`, url: location.href })}><Share2 aria-hidden="true" />Поделиться картой</button>
            <button className={styles.settingsAction} type="button" disabled={loggingOut} aria-busy={loggingOut} onClick={() => void signOut()}><LogOut aria-hidden="true" />{loggingOut ? "Выходим…" : "Выйти"}</button>
          </section>}
        {tab === "rewards" && (
          <section className="customer-page">
            <header>
              <small>Ваши награды</small>
              <h1>Подарки за визиты</h1>
            </header>
            {usableRewards.map((item) => (
                <article
                  className="customer-reward-card reward-available"
                  key={item.id}
                >
                  <Gift />
                  <div>
                    <small>{item.status === "reserved" ? "Зарезервирована" : "Можно использовать"}</small>
                    <h2>{item.name}</h2>
                    <p>
                      {item.expiresAt
                        ? `Используйте до ${new Date(item.expiresAt).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}: покажите карту сотруднику`
                        : "Покажите карту сотруднику при следующем визите"}
                    </p>
                  </div>
                </article>
              ))}
            {pageControl("active")}
            {upcomingReward && <article className="customer-reward-card">
              <Gift />
              <div>
                <small>Следующий подарок</small>
                <h2>{upcomingReward.title}</h2>
                <p>{upcomingReward.detail}</p>
              </div>
            </article>}
            {rewards
              .filter((x) => x.status === "redeemed" || x.status === "expired")
              .map((item) => (
                <article
                  className={`customer-reward-history reward-${item.status}`}
                  key={item.id}
                >
                  <Check />
                  <div>
                    <strong>{item.name}</strong>
                    <small>
                      {item.status === "redeemed"
                        ? `Награда получена ${item.redeemedAt ? new Date(item.redeemedAt).toLocaleString("ru-RU") : ""}`
                        : `Срок действия закончился ${item.expiresAt ? new Date(item.expiresAt).toLocaleDateString("ru-RU") : ""}`}
                    </small>
                  </div>
                </article>
              ))}
            {pageControl("rewards")}
            {!usableRewards.length && !upcomingReward && (
              <div className="customer-empty">
                <Gift />
                <strong>Подарков пока нет</strong>
                <p>
                  Здесь появятся награды после выполнения условий программы.
                </p>
              </div>
            )}
          </section>
        )}
        {tab === "history" && (
          <section className="customer-page">
            <header>
              <small>ИСТОРИЯ</small>
              <h1>Ваши посещения и бонусы</h1>
            </header>
            {Object.keys(grouped).length ? (
              Object.entries(grouped).map(([date, items]) => (
                <div className="customer-history-day" key={date}>
                  <h2>{date}</h2>
                  {items.map((item, i) => (
                    <article key={i}>
                      <span className={item.operation}>
                        <History />
                      </span>
                      <div>
                        <strong>
                          {item.description || "Операция по карте"}
                        </strong>
                        <small>
                          Баланс после операции: {item.balanceAfter}
                        </small>
                      </div>
                      <b>
                        {item.operation === "credit" ? "+" : "−"}
                        {item.amount}
                      </b>
                    </article>
                  ))}
                </div>
              ))
            ) : (
              <div className="customer-empty">
                <History />
                <strong>История пока пуста</strong>
                <p>
                  Здесь появятся посещения, начисления и использованные награды.
                </p>
              </div>
            )}
            {pageControl("history")}
          </section>
        )}
      </div>
      <nav className="customer-tabbar" aria-label="Навигация по карте">
        <button
          className={tab === "home" ? "current" : ""}
          aria-current={tab === "home" ? "page" : undefined}
          onClick={() => setTab("home")}
        >
          <CreditCard aria-hidden="true" />
          <span>Карта гостя</span>
        </button>
        <button
          className={`customer-cashier-button ${styles.qrDock}`}
          aria-label="Показать QR"
          aria-haspopup="dialog"
          onClick={() => setCashierOpen(true)}
        >
          <QrCode aria-hidden="true" />
          <span>QR</span>
        </button>
        <button
          className={tab === "history" ? "current" : ""}
          aria-current={tab === "history" ? "page" : undefined}
          onClick={() => setTab("history")}
        >
          <History />
          <span>История</span>
        </button>
      </nav>
      {cashierOpen && (
        <div
          ref={cashierDialog}
          className="cashier-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cashier-title"
        >
          <header>
            <div>
              <strong>{profile.company}</strong>
              <small>Карта клиента</small>
            </div>
            <button onClick={closeCashier} aria-label="Закрыть">
              <X />
            </button>
          </header>
          <div>
            <h1 id="cashier-title">Покажите этот код сотруднику</h1>
            <span className="cashier-qr">
              <QRCodeSVG
                title="QR карты для сотрудника"
                value={wallet.customerCode}
                size={240}
                level="M"
              />
            </span>
            <p>Не сканируется?</p>
            <section className="cashier-human-code">
              <small>КОД КЛИЕНТА</small>
              <strong>
                {wallet.customerCode.slice(0, 3)} {wallet.customerCode.slice(3)}
              </strong>
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(wallet.customerCode)
                }
              >
                <Copy />
                Скопировать код
              </button>
            </section>
            <p>Сотрудник может найти вас по этому 6-значному коду.</p>
          </div>
        </div>
      )}
    </main>
  );
}

type LoginProps = {
  onAuthenticated: () => void;
  mode: "telegram" | "code";
  setMode: (m: "telegram" | "code") => void;
  identity: { company: string; phone: string };
  message: string;
  busy: boolean;
  requestOtp: (e: FormEvent<HTMLFormElement>) => void;
  verify: (e: FormEvent<HTMLFormElement>) => void;
};
function GuestLogin({
  onAuthenticated,
  mode,
  setMode,
  identity,
  message,
  busy,
  requestOtp,
  verify,
}: LoginProps) {
  const [emailLogin, setEmailLogin] = useState(false);
  if (emailLogin) return <main className="premium-auth"><CustomerEmailAccess login company={identity.company} onAuthenticated={onAuthenticated}/><button type="button" className="auth-link" onClick={()=>setEmailLogin(false)}>Войти через Telegram</button><p>Нет доступа к email? Откройте карту на прежнем устройстве или обратитесь в заведение.</p></main>;
  const content =
    mode === "telegram"
      ? {
          Icon: MessageCircle,
          label: "ЦИФРОВАЯ КАРТА",
          title: "Откройте свою карту",
          text: "Получите одноразовый код в Telegram, подключённый к вашей карте.",
        }
      : {
            Icon: ShieldCheck,
            label: "БЕЗОПАСНЫЙ ВХОД",
            title: "Проверьте Telegram",
            text: `Запрос принят для номера ${identity.phone}. Если код придёт в бота Tappix, введите его здесь. Он действует 5 минут. Нет кода? Повторите запрос позже или выберите вход по подтверждённому email.`,
          };
  return (
    <main className="premium-auth">
      <div className="premium-auth-brand">
        <span>
          <WalletCards />
        </span>
        <strong>Tappix Wallet</strong>
      </div>
      <form
        onSubmit={
          mode === "telegram" ? requestOtp : verify
        }
      >
        <span className="auth-orb">
          <content.Icon />
        </span>
        <small>{content.label}</small>
        <h1>{content.title}</h1>
        <p>{content.text}</p>
        {message && <div role="alert">{message}</div>}
        {identity.company ? (
          <input
            name="company"
            type="hidden"
            value={identity.company}
            readOnly
          />
        ) : (
          <label>
            Компания
            <input
              name="company"
              required
              readOnly={busy}
              autoCapitalize="none"
              spellCheck={false}
              placeholder="например, dentline"
            />
            <small className="auth-hint">
              Название из ссылки на карту, которую вам выдали.
            </small>
          </label>
        )}
        {mode === "telegram" && (
          <label>
            Телефон, указанный в карте
            <input
              name="phone"
              type="tel"
              defaultValue={identity.phone}
              readOnly={busy}
              placeholder="+7 700 000 00 00"
              required
            />
          </label>
        )}
        {mode === "code" && (
          <>
            <label>
              6-значный код
              <input
                name="code"
                readOnly={busy}
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                autoFocus
                required
              />
            </label>
          </>
        )}
        <button disabled={busy}>
          {busy ? "Подождите…" : mode === "telegram" ? "Получить код в Telegram" : "Открыть карту"}
          <ChevronRight />
        </button>
        {mode === "code" && <button
          type="button"
          className="auth-link"
          disabled={busy}
          onClick={() => setMode("telegram")}
        >
          Изменить номер или запросить новый код
        </button>}
        <button type="button" className="auth-link" disabled={busy} onClick={()=>setEmailLogin(true)}>Войти по подтверждённому email</button>
        <p>Нет подключённого Telegram или email? Откройте карту на прежнем устройстве или обратитесь в заведение.</p>
      </form>
    </main>
  );
}
