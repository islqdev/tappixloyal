"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Coffee,
  HeartPulse,
  LoaderCircle,
  QrCode,
  RefreshCw,
  ScanLine,
  Scissors,
  ShoppingBag,
  Target,
  Utensils,
  Wrench,
  X,
} from "lucide-react";
import { api, assetUrl } from "@/lib/api";
import { csrfToken } from "@/lib/csrf";
import { CustomerCardPreview } from "./customer-card-preview";
import styles from "./guided-onboarding.module.css";

type Industry =
  | "coffee"
  | "salon"
  | "restaurant"
  | "autoservice"
  | "clinic"
  | "retail";
type Goal = "repeat" | "average" | "database" | "referrals";
type Branch = { id: string; name: string; address: string; active: boolean };
type Device = {
  id: string;
  branchId: string;
  name: string;
  kind: "nfc" | "qr";
  active: boolean;
  destination: string;
  url: string;
};
type Draft = {
  industry: Industry;
  goal: Goal;
  template: string;
  welcomeBonus: number;
  pointsPerVisit: number;
  birthdayBonus: number;
  visitsForReward: number;
  rewardName: string;
  primaryColor: string;
  welcomeTitle: string;
  welcomeText: string;
  branchId: string;
  branchName: string;
  branchAddress: string;
  touchpointName: string;
};
const templates: Record<
  Industry,
  {
    name: string;
    description: string;
    icon: typeof Coffee;
    values: Partial<Draft>;
  }
> = {
  coffee: {
    name: "Каждый восьмой кофе",
    description: "Быстрый штамп-механизм для частых визитов",
    icon: Coffee,
    values: {
      welcomeBonus: 20,
      pointsPerVisit: 1,
      birthdayBonus: 50,
      visitsForReward: 8,
      rewardName: "Кофе в подарок",
    },
  },
  salon: {
    name: "Cashback + день рождения",
    description: "Возврат клиентов и персональный повод",
    icon: Scissors,
    values: {
      welcomeBonus: 100,
      pointsPerVisit: 100,
      birthdayBonus: 500,
      visitsForReward: 5,
      rewardName: "Уход в подарок",
    },
  },
  restaurant: {
    name: "Уровни и средний чек",
    description: "Награда за регулярность и высокий чек",
    icon: Utensils,
    values: {
      welcomeBonus: 200,
      pointsPerVisit: 150,
      birthdayBonus: 700,
      visitsForReward: 6,
      rewardName: "Десерт от шефа",
    },
  },
  autoservice: {
    name: "Следующее обслуживание",
    description: "Повторный визит и сервисная забота",
    icon: Wrench,
    values: {
      welcomeBonus: 300,
      pointsPerVisit: 300,
      birthdayBonus: 500,
      visitsForReward: 3,
      rewardName: "Диагностика в подарок",
    },
  },
  clinic: {
    name: "Повторный приём",
    description: "Мягкое возвращение без агрессивных скидок",
    icon: HeartPulse,
    values: {
      welcomeBonus: 100,
      pointsPerVisit: 200,
      birthdayBonus: 300,
      visitsForReward: 4,
      rewardName: "Консультация специалиста",
    },
  },
  retail: {
    name: "Cashback и VIP",
    description: "Повторные покупки и рост ценности клиента",
    icon: ShoppingBag,
    values: {
      welcomeBonus: 200,
      pointsPerVisit: 100,
      birthdayBonus: 500,
      visitsForReward: 5,
      rewardName: "VIP-подарок",
    },
  },
};
const initial: Draft = {
  industry: "coffee",
  goal: "repeat",
  template: "Каждый восьмой кофе",
  welcomeBonus: 20,
  pointsPerVisit: 1,
  birthdayBonus: 50,
  visitsForReward: 8,
  rewardName: "Кофе в подарок",
  primaryColor: "#6352ee",
  welcomeTitle: "Добро пожаловать!",
  welcomeText: "Копите бонусы за каждый визит и получайте подарки.",
  branchId: "",
  branchName: "Основной филиал",
  branchAddress: "",
  touchpointName: "QR у кассы",
};
const industryLabels: Record<Industry, string> = {
  coffee: "Кофейня",
  salon: "Салон",
  restaurant: "Ресторан",
  autoservice: "Автосервис",
  clinic: "Клиника",
  retail: "Retail",
};
const goalLabels: Record<Goal, string> = {
  repeat: "Повторные визиты",
  average: "Средний чек",
  database: "Сбор базы",
  referrals: "Рекомендации",
};

type Portal = Record<string, unknown>;
type Identity = { companyId: string; role: string };
const stages = ["Программа", "Оформление", "QR", "Пробный визит"];
const ruleKeys = ["welcomeBonus", "pointsPerVisit", "birthdayBonus", "visitsForReward", "rewardName"] as const;
const appearanceKeys = ["primaryColor", "welcomeTitle", "welcomeText"] as const;
const bonusLabels = { welcomeBonus: "Приветственный бонус", pointsPerVisit: "Бонус за посещение", birthdayBonus: "Бонус на день рождения" };

function restoreDraft(base: Draft, companyId: string): Draft {
  try {
    const saved = JSON.parse(localStorage.getItem(`tappix_guided_launch:${companyId}`) || "null");
    const result = { ...base };
    // Restore only edits based on the same server value; newer saved settings win.
    for (const key of Object.keys(base) as (keyof Draft)[]) {
      const value: unknown = saved?.draft?.[key];
      if (saved?.base?.[key] === base[key] && typeof value === typeof base[key]) {
        if (typeof value === "number" && (!Number.isFinite(value) || value < 0)) continue;
        if (key === "industry" && !Object.hasOwn(templates, String(value))) continue;
        if (key === "goal" && !Object.hasOwn(goalLabels, String(value))) continue;
        Object.assign(result, { [key]: value });
      }
    }
    return result;
  } catch {
    return base;
  }
}

function registrationDevice(items: Device[], branchId: string) {
  return items.find((item) => item.branchId === branchId && item.kind === "qr" && item.active && item.destination === "join");
}

function validDeviceURL(url: string) {
  try { return ["http:", "https:"].includes(new URL(url).protocol); } catch { return false; }
}

function persistedProgram(rules: Partial<Draft>, portal: Portal) {
  const validBonuses = Object.keys(bonusLabels).every((key) => {
    const value = rules[key as keyof typeof bonusLabels];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  });
  if (!validBonuses) return false;
  if (portal.loyaltyMode === "points" || portal.loyaltyMode === "discount") return true;
  return portal.loyaltyMode === "stamps" && typeof portal.stampsTarget === "number"
    && Number.isSafeInteger(portal.stampsTarget) && portal.stampsTarget >= 2 && portal.stampsTarget <= 30
    && typeof portal.stampReward === "string" && Boolean(portal.stampReward.trim());
}

function persistedAppearance(portal: Portal) {
  return appearanceKeys.every((key) => typeof portal[key] === "string" && Boolean(portal[key].trim()));
}

function confirmedVisit(value: unknown): boolean | null {
  if (!value || typeof value !== "object" || !("onboarding" in value)) return null;
  const onboarding = value.onboarding;
  if (!onboarding || typeof onboarding !== "object" || !("testCustomer" in onboarding)) return null;
  return typeof onboarding.testCustomer === "boolean" ? onboarding.testCustomer : null;
}

export function GuidedOnboarding() {
  const [step, setStep] = useState(0),
    [draft, setDraft] = useState<Draft>(initial),
    [branches, setBranches] = useState<Branch[]>([]),
    [devices, setDevices] = useState<Device[]>([]),
    [saving, setSaving] = useState(false),
    [message, setMessage] = useState(""),
    [loading, setLoading] = useState(true),
    [attempt, setAttempt] = useState(0),
    [companyId, setCompanyId] = useState(""),
    [base, setBase] = useState<Draft>(initial),
    [portal, setPortal] = useState<Portal>({}),
    [qr, setQR] = useState<Device | null>(null),
    [programSaved, setProgramSaved] = useState(false),
    [visit, setVisit] = useState<boolean | null>(null),
    [checkingVisit, setCheckingVisit] = useState(false),
    [storageError, setStorageError] = useState(false);
  const busy = useRef(false);
  const session = useRef("");

  useEffect(() => {
    const controller = new AbortController();
    try {
      const theme = localStorage.getItem("tappix:theme");
      if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    } catch {}
    async function load() {
      setLoading(true);
      setMessage("");
      try {
        const identity = await api<Identity>("/auth/me", { signal: controller.signal });
        if (!identity.companyId || identity.role !== "company_owner") throw new Error("Настройка доступна владельцу бизнеса.");
        const nonce = csrfToken();
        const [branchItems, deviceItems, savedRules, savedPortal, dashboard] = await Promise.all([
          api<Branch[]>("/branches", { signal: controller.signal }),
          api<Device[]>("/devices", { signal: controller.signal }),
          api<Partial<Draft>>("/loyalty/rules", { signal: controller.signal }),
          api<Portal>("/settings/guest-portal", { signal: controller.signal }),
          api<unknown>("/dashboard?period=today", { signal: controller.signal }).catch(() => null),
        ]);
        const current = await api<Identity>("/auth/me", { signal: controller.signal });
        if (current.companyId !== identity.companyId || current.role !== "company_owner" || nonce !== csrfToken()) throw new Error("Бизнес изменился. Обновите страницу.");
        if (controller.signal.aborted) return;
        const activeBranches = branchItems.filter((item) => item.active);
        const loaded = { ...initial, branchId: activeBranches[0]?.id || "" };
        for (const key of ruleKeys) {
          if (typeof savedRules[key] === typeof initial[key]) Object.assign(loaded, { [key]: savedRules[key] });
        }
        for (const key of appearanceKeys) {
          if (typeof savedPortal[key] === "string") Object.assign(loaded, { [key]: savedPortal[key] });
        }
        if (savedPortal.loyaltyMode === "stamps") {
          if (typeof savedPortal.stampsTarget === "number") loaded.visitsForReward = savedPortal.stampsTarget;
          if (typeof savedPortal.stampReward === "string") loaded.rewardName = savedPortal.stampReward;
        }
        const restored = restoreDraft(loaded, identity.companyId);
        if (restored.branchId && !activeBranches.some((item) => item.id === restored.branchId)) restored.branchId = loaded.branchId;
        session.current = nonce;
        setCompanyId(identity.companyId);
        setBase(loaded);
        setDraft(restored);
        setPortal(savedPortal);
        setBranches(activeBranches);
        setDevices(deviceItems);
        setProgramSaved(persistedProgram(savedRules, savedPortal));
        setVisit(confirmedVisit(dashboard));
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Не удалось загрузить настройки");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!companyId || loading) return;
    try {
      localStorage.setItem(`tappix_guided_launch:${companyId}`, JSON.stringify({ draft, base }));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [draft, base, companyId, loading]);

  const estimated = draft.welcomeBonus * 50 + draft.pointsPerVisit * 300 + draft.birthdayBonus * 5;
  const mode = typeof portal.loyaltyMode === "string" ? portal.loyaltyMode : "stamps";
  const validProgram = Object.keys(bonusLabels).every((key) => Number.isSafeInteger(draft[key as keyof typeof bonusLabels]) && draft[key as keyof typeof bonusLabels] >= 0)
    && Number.isSafeInteger(draft.visitsForReward) && draft.visitsForReward >= (mode === "stamps" ? 2 : 0)
    && (mode !== "stamps" || draft.visitsForReward <= 30) && (mode !== "stamps" || Boolean(draft.rewardName.trim()));
  const programDirty = ruleKeys.some((key) => draft[key] !== base[key]);
  const appearanceDirty = appearanceKeys.some((key) => draft[key] !== base[key]);
  const activeQR = registrationDevice(devices, draft.branchId);
  const stageStatus = [
    programDirty ? "Не сохранено" : programSaved ? "Сохранено" : "Не настроено",
    appearanceDirty ? "Не сохранено" : persistedAppearance(portal) ? "Сохранено" : "Не настроено",
    activeQR && validDeviceURL(activeQR.url) ? "Активен" : "Не готов",
    visit === true ? "Есть посещение" : visit === false ? "Не подтверждён" : "Нет данных",
  ];
  const stageDone = stageStatus.map((status) => ["Сохранено", "Активен", "Есть посещение"].includes(status));

  async function checkVisit() {
    if (checkingVisit || loading || !companyId) return;
    setCheckingVisit(true);
    setVisit(null);
    setMessage("");
    try {
      const identity = await api<Identity>("/auth/me");
      if (identity.companyId !== companyId || identity.role !== "company_owner" || csrfToken() !== session.current) throw new Error("Бизнес изменился. Обновите страницу.");
      const dashboard = await api<unknown>("/dashboard?period=today");
      const current = await api<Identity>("/auth/me");
      if (current.companyId !== companyId || current.role !== "company_owner" || csrfToken() !== session.current) throw new Error("Бизнес изменился. Обновите страницу.");
      setVisit(confirmedVisit(dashboard));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось проверить посещение");
    } finally {
      setCheckingVisit(false);
    }
  }

  function update(values: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...values }));
    setQR(null);
  }
  function chooseIndustry(industry: Industry) {
    const value = templates[industry];
    update({
      industry,
      template: value.name,
      ...value.values,
    });
  }
  function next() {
    setStep((value) => Math.min(stages.length - 1, value + 1));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function back() {
    setStep((value) => Math.max(0, value - 1));
  }
  async function launch() {
    if (busy.current || loading || !companyId || !validProgram) return;
    busy.current = true;
    setSaving(true);
    setMessage("");
    try {
      async function verifyTenant() {
        const current = await api<Identity>("/auth/me");
        if (current.companyId !== companyId || current.role !== "company_owner" || csrfToken() !== session.current) throw new Error("Бизнес изменился. Обновите страницу перед сохранением.");
      }
      await verifyTenant();
      const [freshPortal, freshDevices, freshBranches, freshRules] = await Promise.all([
        api<Portal>("/settings/guest-portal"), api<Device[]>("/devices"), api<Branch[]>("/branches"), api<Partial<Draft>>("/loyalty/rules"),
      ]);
      await verifyTenant();
      const activeBranches = freshBranches.filter((item) => item.active);
      setBranches(activeBranches);
      setDevices(freshDevices);
      let branchId = draft.branchId;
      if (branchId && !activeBranches.some((item) => item.id === branchId)) throw new Error("Филиал недоступен. Выберите другой филиал.");
      if (!branchId) {
        if (!draft.branchName.trim() || !draft.branchAddress.trim()) throw new Error("Укажите название и адрес филиала.");
        const branch = await api<{ id: string }>("/branches", {
          method: "POST",
          body: JSON.stringify({
            name: draft.branchName,
            address: draft.branchAddress,
          }),
        });
        branchId = branch.id;
        setBranches((items) => [...items, { id: branchId, name: draft.branchName, address: draft.branchAddress, active: true }]);
        setDraft((value) => ({ ...value, branchId }));
      }
      const changedRules = ruleKeys.filter((key) => draft[key] !== base[key]);
      // The legacy endpoint replaces rules. Do not invoke it for untouched settings.
      if (changedRules.length) {
        await verifyTenant();
        await api("/loyalty/rules", {
          method: "PATCH",
          body: JSON.stringify({ ...freshRules, ...Object.fromEntries(changedRules.map((key) => [key, draft[key]])) }),
        });
      }
      const portalChanges: Portal = {};
      for (const key of appearanceKeys) if (draft[key] !== base[key]) portalChanges[key] = draft[key];
      if (!freshPortal.loyaltyMode) portalChanges.loyaltyMode = "stamps";
      if ((freshPortal.loyaltyMode || "stamps") === "stamps") {
        if (!freshPortal.loyaltyMode || draft.visitsForReward !== base.visitsForReward) portalChanges.stampsTarget = draft.visitsForReward;
        if (!freshPortal.loyaltyMode || draft.rewardName !== base.rewardName) portalChanges.stampReward = draft.rewardName;
      }
      if (Object.keys(portalChanges).length) {
        await verifyTenant();
        await api("/settings/guest-portal", {
          method: "PATCH",
          body: JSON.stringify({ ...freshPortal, ...portalChanges }),
        });
      }
      let device = registrationDevice(freshDevices, branchId);
      if (!device) {
        if (!draft.touchpointName.trim()) throw new Error("Укажите название QR-точки.");
        await verifyTenant();
        const created = await api<Pick<Device, "id" | "url">>("/devices", {
          method: "POST",
          body: JSON.stringify({
            branchId,
            kind: "qr",
            name: draft.touchpointName,
            destination: "join",
          }),
        });
        device = { ...created, branchId, kind: "qr", name: draft.touchpointName, active: true, destination: "join" };
        setDevices((items) => [...items, device!]);
      }
      await verifyTenant();
      if (!validDeviceURL(device.url)) throw new Error("Сервер не вернул ссылку QR. Повторите попытку.");
      setPortal({ ...freshPortal, ...portalChanges });
      setProgramSaved(persistedProgram({ ...freshRules, ...Object.fromEntries(changedRules.map((key) => [key, draft[key]])) }, { ...freshPortal, ...portalChanges }));
      setQR(device);
      setBase({ ...draft, branchId });
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось запустить программу",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return (
    <main className={`guided-launch guided-owner-launch ${styles.launch}`}>
      <header className="guided-topbar">
        <Link href="/" aria-label="Закрыть мастер">
          <X />
        </Link>
        <div>
          <strong>Tappix</strong>
          <span>Запуск программы</span>
        </div>
        <small>
          Шаг {step + 1} из {stages.length}
        </small>
      </header>
      <div className="guided-progress">
        <i style={{ width: `${loading ? 0 : (stageDone.filter(Boolean).length / stages.length) * 100}%` }} />
      </div>
      <div className="guided-shell">
        <aside>
          <small>ЗАПУСК ПРОГРАММЫ</small>
          <ol>
            {stages.map((label, index) => (
              <li
                className={index === step ? "current" : ""}
                aria-current={index === step ? "step" : undefined}
                key={label}
              >
                <span>{!loading && stageDone[index] ? <Check aria-hidden="true" /> : index + 1}</span>
                <div className={styles.stageLabel}>{label}<small>{loading ? "Загрузка…" : !companyId ? "Нет данных" : stageStatus[index]}</small></div>
              </li>
            ))}
          </ol>
        </aside>
        <section className="guided-content">
          {message && <div className="guided-error" role="alert">{message}</div>}
          {storageError && <p role="alert">Черновик доступен только до закрытия страницы: хранилище браузера недоступно.</p>}
          {loading ? <p role="status">Загружаем сохранённые настройки…</p> : !companyId ? (
            <button onClick={() => setAttempt((value) => value + 1)}>Повторить загрузку</button>
          ) : (
            <fieldset className="guided-form" disabled={saving}>
              {step === 0 && (
                <div className="guided-step">
                  <small>ШАГ 1</small>
                  <h1>Программа</h1>
                  <p>{mode === "stamps" ? "Награда за повторные визиты" : mode === "discount" ? "Действующая программа скидок" : "Действующая бонусная программа"}</p>
                  <div className="economy-form">
                    <label>Визитов до награды<input type="number" min={mode === "stamps" ? 2 : 0} max={mode === "stamps" ? 30 : undefined} value={draft.visitsForReward} onChange={(e) => update({ visitsForReward: Number(e.target.value) })} /></label>
                    <label>Название награды<input value={draft.rewardName} onChange={(e) => update({ rewardName: e.target.value })} /></label>
                  </div>
                  {!validProgram && <p role="alert">Проверьте бонусы и порог награды{mode === "stamps" ? ": от 2 до 30 визитов, название обязательно." : "."}</p>}
                  <details className="guided-details">
                    <summary>Бонусы и экономика</summary>
                    <div className="economy-form">
                      {Object.entries(bonusLabels).map(([key, label]) => <label key={key}>{label}<input type="number" min="0" value={draft[key as keyof typeof bonusLabels]} onChange={(e) => update({ [key]: Number(e.target.value) })} /></label>)}
                    </div>
                    <p>Прогноз: ≈ {estimated.toLocaleString("ru-RU")} бонусов при 50 регистрациях, 300 визитах и 5 днях рождения. Это прогноз, а не списание денег.</p>
                    <Link href="/loyalty">Все настройки программы</Link>
                  </details>
                  <details className="guided-details">
                    <summary>Отраслевые шаблоны и цель</summary>
                  <div className="industry-grid">
                    {Object.entries(templates).map(([key, value]) => {
                      const Icon = value.icon;
                      return (
                        <button
                          className={draft.industry === key ? "selected" : ""}
                          onClick={() => chooseIndustry(key as Industry)}
                          aria-pressed={draft.industry === key}
                          key={key}
                        >
                          <Icon />
                          <strong>{value.name}</strong>
                          <small>{industryLabels[key as Industry]}</small>
                          <Check />
                        </button>
                      );
                    })}
                  </div>
                  <h2>Главная цель</h2>
                  <div className="goal-grid">
                    {(
                      [
                        [
                          "repeat",
                          "Повторные визиты",
                          "Вернуть клиента быстрее",
                        ],
                        [
                          "average",
                          "Средний чек",
                          "Стимулировать большую покупку",
                        ],
                        ["database", "Сбор базы", "Получить больше контактов"],
                        [
                          "referrals",
                          "Рекомендации",
                          "Запустить сарафанное радио",
                        ],
                      ] as [Goal, string, string][]
                    ).map(([key, title, text]) => (
                      <button
                        className={draft.goal === key ? "selected" : ""}
                        onClick={() => update({ goal: key })}
                        aria-pressed={draft.goal === key}
                        key={key}
                      >
                        <Target />
                        <span>
                          <strong>{title}</strong>
                          <small>{text}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                  </details>
                </div>
              )}
              {step === 1 && (
                <div className="guided-step">
                  <small>ШАГ 2</small>
                  <h1>Оформление</h1>
                  <p>
                    Клиент увидит этот экран сразу после NFC-касания или QR.
                  </p>
                  <div className="brand-layout">
                    <div>
                      <label>
                        Основной цвет
                        <input
                          type="color"
                          value={draft.primaryColor}
                          onChange={(e) =>
                            update({ primaryColor: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Приветствие
                        <input
                          value={draft.welcomeTitle}
                          onChange={(e) =>
                            update({ welcomeTitle: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Короткое описание
                        <textarea
                          rows={4}
                          value={draft.welcomeText}
                          onChange={(e) =>
                            update({ welcomeText: e.target.value })
                          }
                        />
                      </label>
                      <details className="guided-details">
                        <summary>Логотип, фото и остальные настройки</summary>
                        <div className="guided-brand-assets">
                          {typeof portal.logoUrl === "string" && portal.logoUrl && <Image src={assetUrl(portal.logoUrl)} alt="Сохранённый логотип" width={64} height={64} unoptimized />}
                          {typeof portal.backgroundUrl === "string" && portal.backgroundUrl && <Image src={assetUrl(portal.backgroundUrl)} alt="Сохранённое фото карты" width={180} height={100} unoptimized />}
                        </div>
                        <Link href="/loyalty">Настроить оформление карты</Link>
                      </details>
                    </div>
                    {mode === "stamps" && <figure className="guided-progress-preview">
                      <figcaption>Пример прогресса награды, без оформления карты</figcaption>
                      <CustomerCardPreview color={draft.primaryColor} progress={0} target={Math.min(30, Math.max(2, draft.visitsForReward))} reward={draft.rewardName}/>
                    </figure>}
                  </div>
                </div>
              )}
              {step === 2 && (
                <div className="guided-step">
                  <small>ШАГ 3</small>
                  <h1>QR</h1>
                  {qr ? <div className="guided-qr-result">
                    <p role="status">Настройки сохранены. QR регистрации активен.</p>
                    <QRCodeSVG value={qr.url} size={192} level="M" marginSize={4} title="QR регистрации клиента" />
                    <strong>{qr.name}</strong>
                    <a href={qr.url} target="_blank" rel="noreferrer">Открыть карту гостя</a>
                    <code>{qr.url}</code>
                    <Link href="/devices">Управление QR и NFC</Link>
                  </div> : <>
                  <p>QR регистрации для выбранного филиала.</p>
                  {branches.length > 0 && (
                    <label className="guided-select">
                      Существующий филиал
                      <select
                        value={draft.branchId}
                        onChange={(e) =>
                          update({ branchId: e.target.value })
                        }
                      >
                        <option value="">Создать новый</option>
                        {branches.map((branch) => (
                          <option key={branch.id} value={branch.id}>
                            {branch.name} · {branch.address}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {!draft.branchId && (
                    <div className="branch-fields">
                      <label>
                        Название филиала
                        <input
                          value={draft.branchName}
                          onChange={(e) =>
                            update({ branchName: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Адрес
                        <input
                          value={draft.branchAddress}
                          onChange={(e) =>
                            update({
                              branchAddress: e.target.value,
                            })
                          }
                          placeholder="Город, улица, дом"
                        />
                      </label>
                    </div>
                  )}
                  {!registrationDevice(devices, draft.branchId) && <div className="guided-select">
                    <label htmlFor="guided-touchpoint-name">Название QR-точки</label>
                    <input
                      id="guided-touchpoint-name"
                      aria-describedby="guided-touchpoint-hint"
                      value={draft.touchpointName}
                      onChange={(e) =>
                        update({ touchpointName: e.target.value })
                      }
                    />
                    <small id="guided-touchpoint-hint">Например: стойка, касса или столик.</small>
                  </div>}
                  <div className="touchpoint-preview">
                    <QrCode />
                    <div>
                      <strong>{registrationDevice(devices, draft.branchId)?.name || draft.touchpointName}</strong>
                      <small>Регистрация клиента → цифровая карта</small>
                    </div>
                    <b>{registrationDevice(devices, draft.branchId) ? "Существующая точка" : "Будет создана"}</b>
                  </div>
                  </>}
                </div>
              )}
              {step === 3 && (
                <div className="guided-step">
                  <small>ШАГ 4</small>
                  <h1>Пробный визит</h1>
                  <p role="status">{checkingVisit ? "Проверяем посещение…" : visit === true ? "Подтверждённое посещение найдено" : visit === false ? "Пробный визит не подтверждён" : "Статус посещения недоступен"}</p>
                  {visit === true && <p>В компании есть посещение, подтверждённое сотрудником. Конкретного гостя можно проверить в истории клиентов.</p>}
                  <p>Регистрация карты и открытие QR не считаются визитом. Сотрудник подтверждает посещение в сканере; оно попадёт в реальную историю клиента.</p>
                  <div className="guided-trial-links">
                    {qr && <a href={qr.url} target="_blank" rel="noreferrer"><QrCode />Открыть карту гостя</a>}
                    <Link href="/scanner" target="_blank" rel="noreferrer"><ScanLine />Открыть сканер сотрудника</Link>
                    <Link href="/customers">История клиентов</Link>
                    <button className={styles.checkVisit} type="button" disabled={checkingVisit} onClick={() => void checkVisit()}><RefreshCw aria-hidden="true" />{checkingVisit ? "Проверяем…" : "Проверить посещение"}</button>
                  </div>
                </div>
              )}
              <footer className="guided-actions">
                <button onClick={back} disabled={step === 0 || saving}>
                  <ArrowLeft />
                  Назад
                </button>
                {step === 2 && !qr ? (
                  <button className="primary" disabled={saving || !validProgram || (!draft.branchId && (!draft.branchName.trim() || !draft.branchAddress.trim())) || (!registrationDevice(devices, draft.branchId) && !draft.touchpointName.trim())} onClick={() => void launch()}>
                    {saving ? <LoaderCircle className="spin" /> : <QrCode />}
                    {saving ? "Сохраняем…" : "Сохранить и получить QR"}
                  </button>
                ) : step < stages.length - 1 ? (
                  <button className="primary" onClick={next} disabled={saving || !validProgram}>
                    Продолжить
                    <ArrowRight />
                  </button>
                ) : (
                  <Link href="/">Вернуться в обзор</Link>
                )}
              </footer>
            </fieldset>
          )}
        </section>
      </div>
    </main>
  );
}
