"use client";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { Check, ChevronDown, Coins, Eye, Gift, ImageUp, Info, Percent, QrCode, Save, Stamp, X } from "lucide-react";
import { api, assetUrl } from "@/lib/api";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import styles from "./program-mechanics.module.css";

// Настройка программы лояльности в системе Apple HIG.
//
// Главное решение владельца — бонусы или скидка — вынесено в segmented control
// наверху экрана; под ним открывается только та группа полей, которая относится
// к выбранному режиму. Раньше все режимы были равноправными карточками в списке,
// и понять, что именно сейчас включено, можно было лишь по галочке.
//
// Идентификаторы режимов остались прежними ("points" | "stamps" | "discount"):
// от них зависят reward_rules и карта клиента, поэтому переименование здесь
// стоило бы миграции без выигрыша.

type Mode = "points" | "stamps" | "discount";

type Settings = {
  loyaltyMode: Mode;
  programEnabled: boolean;
  // Бонусы
  cashbackPercent: number;
  pointsLifetimeDays: number;
  maxRedeemPercent: number;
  // Штампы
  stampsTarget: number;
  stampReward: string;
  // Скидка
  discountValue: number;
  discountMinCheck: number;
  discountStart: number;
  discountStep: number;
  discountMax: number;
  visitsPerStep: number;
  primaryColor?: string;
  secondaryColor?: string;
  logoUrl?: string;
  backgroundUrl?: string;
  cardStyle?: string;
  themeMode?: string;
  [key: string]: unknown;
};

// Значения по умолчанию совпадают с прежним поведением: нулевой кэшбэк означает
// плоское начисление из loyalty_rules, нулевой потолок — списание без ограничения.
const defaults: Settings = {
  loyaltyMode: "points",
  programEnabled: true,
  cashbackPercent: 0,
  pointsLifetimeDays: 0,
  maxRedeemPercent: 0,
  stampsTarget: 6,
  stampReward: "Подарок",
  discountValue: 0,
  discountMinCheck: 0,
  discountStart: 3,
  discountStep: 2,
  discountMax: 15,
  visitsPerStep: 3,
};

const modes = [
  {
    id: "points" as const,
    Icon: Coins,
    title: "Бонусная система",
    short: "Кэшбэк",
    mobileLabel: "Бонусы",
    hint: "Клиенты получают баллы за покупки и тратят их при следующих визитах — это повышает LTV и возвращаемость.",
  },
  {
    id: "discount" as const,
    Icon: Percent,
    title: "Растущая скидка",
    short: "Скидка",
    mobileLabel: "Скидка",
    hint: "Скидка растёт с посещениями: задайте начальный процент, шаг и максимальное значение.",
  },
  {
    id: "stamps" as const,
    Icon: Stamp,
    title: "Подарок за визиты",
    short: "Штампы",
    mobileLabel: "За визиты",
    hint: "Клиент приходит несколько раз и получает подарок — хорошо работает в кафе, салонах и стоматологиях.",
  },
];

const money = new Intl.NumberFormat("ru-RU");
const mobileQuery = "(max-width: 760px)";
const editorTabs = ["Настройка", "Предпросмотр"];

function AdvancedSettings({ mobile, label, children }: { mobile: boolean; label: string; children: React.ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className={styles.advanced}>
      {mobile && <button type="button" className={styles.disclosure} aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>{label}<ChevronDown aria-hidden="true" /></button>}
      <div id={id} className={styles.advancedContent} hidden={mobile && !expanded}>{children}</div>
    </div>
  );
}

export function ProgramMechanics() {
  const editor = useRef<HTMLDivElement>(null);
  const focusBeforeResize = useRef<HTMLElement | null>(null);
  const desktopPreview = useRef<HTMLButtonElement>(null);
  const publishTrigger = useRef<HTMLButtonElement>(null);
  const closingDialog = useRef<"preview" | "publish" | null>(null);
  const subscribeToViewport = useCallback((listener: () => void) => {
    const media = window.matchMedia?.(mobileQuery);
    const changed = () => {
      const focused = document.activeElement;
      focusBeforeResize.current = focused instanceof HTMLElement && editor.current?.contains(focused) && !focused.closest('[role="dialog"]') ? focused : null;
      listener();
    };
    media?.addEventListener("change", changed);
    return () => media?.removeEventListener("change", changed);
  }, []);
  const mobile = useSyncExternalStore(subscribeToViewport, () => window.matchMedia?.(mobileQuery).matches ?? false, () => false);
  const [editorTab, setEditorTab] = useState(0);
  const editorId = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const [value, setValue] = useState<Settings>(defaults);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<"logo" | "background" | null>(null);
  const [companyName, setCompanyName] = useState("Ваша компания");
  const [message, setMessage] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const segments = useRef<(HTMLButtonElement | null)[]>([]);
  const previewDialog = useDialogFocusTrap<HTMLElement>(previewOpen, () => setPreviewOpen(false));
  const publishDialog = useDialogFocusTrap<HTMLElement>(publishOpen, () => setPublishOpen(false));

  useEffect(() => {
    if (previewOpen || publishOpen) {
      closingDialog.current = publishOpen ? "publish" : "preview";
      return;
    }
    const closed = closingDialog.current;
    if (!closed) return;
    // The shared trap restores first; its original trigger may have unmounted on resize.
    const frame = requestAnimationFrame(() => {
      closingDialog.current = null;
      if (document.activeElement && document.activeElement !== document.body) return;
      const trigger = closed === "publish" ? publishTrigger.current : desktopPreview.current;
      const fallback = mobile ? tabs.current[editorTab] : desktopPreview.current;
      (trigger && !trigger.disabled ? trigger : fallback)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [previewOpen, publishOpen, mobile, editorTab]);

  useEffect(() => {
    const focused = focusBeforeResize.current;
    focusBeforeResize.current = null;
    if (!focused || (focused.isConnected && !focused.closest("[hidden]"))) return;
    // Breakpoint changes can hide a field or remove a focused tab/preview button.
    if (mobile) tabs.current[editorTab]?.focus();
    else if (editorTab === 1) desktopPreview.current?.focus();
    else segments.current.find((segment) => segment?.getAttribute("aria-checked") === "true")?.focus();
  }, [mobile, editorTab]);

  useEffect(() => {
    api<Partial<Settings>>("/settings/guest-portal")
      .then((saved) => { setValue({ ...defaults, ...saved }); setLoaded(true); })
      .catch((e) => { setMessage(e.message); setLoadError(true); });
  }, []);

  useEffect(() => {
    api<{ name: string }>("/settings/company")
      .then((company) => setCompanyName(company.name))
      .catch(() => {});
  }, []);

  function update(patch: Partial<Settings>) {
    if (!loaded) return;
    setValue((current) => ({ ...current, ...patch }));
    setDirty(true);
    setMessage("");
  }

  async function uploadCardImage(file: File, kind: "logo" | "background") {
    if (!loaded) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
      setMessage("Выберите PNG, JPG или WebP размером до 10 МБ.");
      return;
    }
    setUploading(kind);
    setMessage("");
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("kind", kind === "logo" ? "logo" : "asset");
      const uploaded = await api<{ url: string }>("/upload", { method: "POST", body });
      update({ [kind === "logo" ? "logoUrl" : "backgroundUrl"]: uploaded.url });
      setMessage("Изображение загружено. Опубликуйте карту, чтобы его увидели клиенты.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить изображение");
    } finally {
      setUploading(null);
    }
  }

  async function save() {
    if (!loaded || !dirty) return;
    setSaving(true);
    setMessage("");
    try {
      await api("/settings/guest-portal", { method: "PATCH", body: JSON.stringify(value) });
      setMessage("Программа обновлена");
      setDirty(false);
      setPublishOpen(false);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Не удалось опубликовать программу");
    } finally {
      setSaving(false);
    }
  }

  // role="radio" обязывает переключать выбор стрелками — с одним лишь Tab
  // segmented control остаётся недоступным с клавиатуры.
  function onSegmentKey(event: React.KeyboardEvent, index: number) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1
      : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + modes.length) % modes.length;
    update({ loyaltyMode: modes[next].id });
    segments.current[next]?.focus();
  }

  function onTabKey(event: React.KeyboardEvent, index: number) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? 1
      : event.key === "ArrowRight" || event.key === "ArrowLeft" ? 1 - index : null;
    if (next === null) return;
    event.preventDefault();
    setEditorTab(next);
    tabs.current[next]?.focus();
  }

  const active = modes.find((mode) => mode.id === value.loyaltyMode) ?? modes[0];
  const accent = value.primaryColor || "var(--accent)";
  const secondary = value.secondaryColor || "#1f3b64";
  const cardStyle = value.cardStyle === "solid" || value.cardStyle === "glass" ? value.cardStyle : "gradient";
  const background = value.backgroundUrl ? assetUrl(value.backgroundUrl) : "";
  const invalidDiscount = value.loyaltyMode === "discount" && value.discountMax < value.discountStart;

  const previewCard = (
    <div className="phone-preview">
      <div className="phone-top"><i /><i /><i /></div>
      <div
        className={`mini-pass card-style-${cardStyle} ${value.themeMode === "light" ? "card-theme-light" : ""} ${background ? "has-photo" : ""}`}
        style={{ "--pass-accent": accent, "--pass-secondary": secondary, "--pass-image": background ? `url("${background}")` : "none" } as React.CSSProperties}
      >
        <header>
          <span>{value.logoUrl ? <Image src={assetUrl(value.logoUrl)} alt="" width={32} height={32} unoptimized /> : companyName.slice(0, 1)}</span>
          <strong>{companyName}</strong>
          <i>{value.loyaltyMode === "stamps" ? "ПОСЕЩЕНИЯ" : value.loyaltyMode === "discount" ? "СКИДКА" : "БОНУСЫ"}</i>
        </header>
        {value.loyaltyMode === "points" && (
          <div className="mini-balance">
            <small>ВАШ БАЛАНС</small>
            <strong>420</strong>
            <span>≈ 420 ₸ на следующую покупку</span>
          </div>
        )}
        {value.loyaltyMode === "stamps" && (
          <>
            <div className="mini-stamps">
              {Array.from({ length: Math.min(12, value.stampsTarget) }, (_, i) => (
                <span className={i < 1 ? "filled" : ""} key={i}>{i < 1 ? <Check /> : i + 1}</span>
              ))}
            </div>
            <p className="mini-reward">
              <Gift />Ещё {Math.max(value.stampsTarget - 1, 0)} посещений: {value.stampReward || "Ваша награда"}
            </p>
          </>
        )}
        {value.loyaltyMode === "discount" && (
          <div className="mini-discount">
            <small>ВАША СКИДКА</small>
            <strong>{value.discountStart}%</strong>
            <p>Ещё +{value.discountStep}% за каждые {value.visitsPerStep} посещения, до {value.discountMax}%</p>
          </div>
        )}
        <footer>
          <div><small>УЧАСТНИК</small><strong>Мадина</strong></div>
          <b><QrCode /></b>
        </footer>
      </div>
    </div>
  );

  const actions = (
    <div className="apple-actions">
      {invalidDiscount
        ? <span role="alert" id={`${editorId}-validation`}>Максимальная скидка не может быть меньше начальной. Проверьте дополнительные настройки скидки.</span>
        : <span role="status">{message || (dirty ? "Есть неопубликованные изменения" : "Все изменения опубликованы")}</span>}
      <button
        ref={publishTrigger}
        type="button"
        className="is-primary"
        disabled={!loaded || saving || uploading !== null || !dirty || invalidDiscount}
        aria-describedby={invalidDiscount ? `${editorId}-validation` : undefined}
        onClick={() => setPublishOpen(true)}
      >
        <Save aria-hidden="true" />Опубликовать
      </button>
    </div>
  );

  return (
    <div ref={editor} className="apple-loyalty" data-testid="program-editor">
      {loadError && <p role="alert" className="apple-config-note">Не удалось загрузить настройки карты. Обновите страницу перед изменениями: публикация отключена.</p>}
      {!loaded && !loadError && <p role="status">Загружаем настройки программы…</p>}
      {/* Заголовок раздела — h1 из SectionShell выше по дереву. Повторять его
          здесь нельзя: два заголовка с одним и тем же текстом ломают навигацию
          по заголовкам и делают локатор в product-happy-path неоднозначным.
          Эта панель несёт то, чего в общем заголовке нет: состояние и рубильник. */}
      <header className="apple-loyalty-header">
        <div>
          <p className={value.programEnabled ? "apple-loyalty-status is-lead" : "apple-loyalty-status is-lead is-paused"}>
            <i aria-hidden="true" />
            {value.programEnabled ? "Активна" : "Приостановлена"}
            <span aria-hidden="true">•</span>
            {dirty ? "Есть неопубликованные изменения" : "Синхронизировано"}
          </p>
          <p className="apple-loyalty-lede">
            {value.programEnabled
              ? value.loyaltyMode === "stamps"
                ? "Клиенты видят карту и приближаются к подарку с каждым посещением."
                : value.loyaltyMode === "discount"
                  ? "Клиенты видят карту, а скидка растёт с каждым этапом посещений."
                  : "Клиенты видят карту и получают бонусы за покупки или посещения."
              : "Начисления остановлены. Карты клиентов сохранены — программу можно включить в любой момент."}
          </p>
        </div>
        <div className="apple-switch">
          <label id="program-toggle-label" htmlFor="program-toggle">
            {value.programEnabled ? "Программа включена" : "Программа выключена"}
          </label>
          <button
            id="program-toggle"
            type="button"
            role="switch"
            aria-checked={value.programEnabled}
            aria-labelledby="program-toggle-label"
            disabled={!loaded}
            onClick={() => update({ programEnabled: !value.programEnabled })}
          />
        </div>
      </header>

      {mobile && <div className={styles.tabs} role="tablist" aria-label="Редактор программы лояльности">
        {editorTabs.map((label, index) => <button
          key={label}
          type="button"
          role="tab"
          id={`${editorId}-tab-${index}`}
          aria-controls={`${editorId}-panel-${index}`}
          aria-selected={editorTab === index}
          tabIndex={editorTab === index ? 0 : -1}
          ref={(element) => { tabs.current[index] = element; }}
          onClick={() => setEditorTab(index)}
          onKeyDown={(event) => onTabKey(event, index)}
        >{label}</button>)}
      </div>}

      <div className={styles.settings} role={mobile ? "tabpanel" : undefined} id={`${editorId}-panel-0`} aria-labelledby={mobile ? `${editorId}-tab-0` : undefined} hidden={mobile && editorTab !== 0} tabIndex={mobile ? 0 : undefined}>
      <section className="apple-mode">
        <small>ШАГ 1 · ОСНОВНОЙ СЦЕНАРИЙ</small>
        <h2>За что клиент будет возвращаться?</h2>
        <div className="apple-segmented" role="radiogroup" aria-label="Тип программы лояльности">
          {modes.map((mode, index) => (
            <button
              key={mode.id}
              type="button"
              role="radio"
              aria-label={mode.title}
              aria-checked={value.loyaltyMode === mode.id}
              tabIndex={value.loyaltyMode === mode.id ? 0 : -1}
              ref={(element) => { segments.current[index] = element; }}
              onKeyDown={(event) => onSegmentKey(event, index)}
              onClick={() => update({ loyaltyMode: mode.id })}
              disabled={!loaded}
            >
              <mode.Icon aria-hidden="true" />
              <span className="apple-mode-full-label">{mode.title}</span>
              <span className="apple-mode-mobile-label" aria-hidden="true">{mode.mobileLabel}</span>
            </button>
          ))}
        </div>
        {/* aria-live: смена режима меняет и подсказку, и состав полей ниже —
            без объявления это изменение проходит мимо скринридера. */}
        <p className="apple-mode-hint" aria-live="polite">{active.hint}</p>
      </section>

      <section className="apple-config">
        <header>
          <h2>ШАГ 2 · {active.title}</h2>
          <p>Изменения применяются ко всем филиалам после публикации.</p>
        </header>

        {value.loyaltyMode === "points" && (
          <>
            <div className="apple-row">
              <div>
                <strong>Кэшбэк от суммы чека</strong>
                <small>Сколько процентов покупки возвращается клиенту баллами</small>
              </div>
              <div className="apple-slider">
                <input
                  type="range"
                  min="0"
                  max="50"
                  step="1"
                  value={value.cashbackPercent}
                  aria-label="Кэшбэк от суммы чека, процент"
                  onChange={(e) => update({ cashbackPercent: Number(e.target.value) })}
                />
                <output>{value.cashbackPercent}%</output>
              </div>
            </div>

            <AdvancedSettings mobile={mobile} label="Дополнительные настройки бонусов">
            <div className="apple-row">
              <div>
                <strong>Срок жизни баллов</strong>
                <small>Через сколько дней сгорают неиспользованные баллы. 0 — не сгорают</small>
              </div>
              <div className="apple-field">
                <input
                  type="number"
                  min="0"
                  max="3650"
                  value={value.pointsLifetimeDays}
                  aria-label="Срок жизни баллов в днях"
                  onChange={(e) => update({ pointsLifetimeDays: Number(e.target.value) })}
                />
                <span>дней</span>
              </div>
            </div>

            <div className="apple-row">
              <div>
                <strong>Максимальная оплата бонусами</strong>
                <small>Какую долю чека клиент может закрыть баллами</small>
              </div>
              <div className="apple-slider">
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  value={value.maxRedeemPercent}
                  aria-label="Максимальная доля чека, оплачиваемая бонусами"
                  onChange={(e) => update({ maxRedeemPercent: Number(e.target.value) })}
                />
                <output>{value.maxRedeemPercent === 0 ? "Без лимита" : `${value.maxRedeemPercent}%`}</output>
              </div>
            </div>
            </AdvancedSettings>

            <p className="apple-config-note">
              <Info aria-hidden="true" />
              {value.cashbackPercent === 0
                ? "Баллы за визит задаются в дополнительных правилах ниже."
                : `При чеке 10 000 ₸ клиент получит ${money.format(Math.round(10000 * value.cashbackPercent / 100))} баллов.`}
              {" "}Оплата баллами: {value.maxRedeemPercent === 0 ? "без лимита" : `до ${money.format(10000 * value.maxRedeemPercent / 100)} ₸ с такого чека`}.
            </p>
          </>
        )}

        {value.loyaltyMode === "discount" && (
          <>
            <div className="apple-row">
              <div>
                <strong>Начальная скидка</strong>
                <small>Процент при регистрации клиента</small>
              </div>
              <div className="apple-field">
                <input
                  type="number"
                  min="0"
                  max="90"
                  value={value.discountStart}
                  aria-label="Начальная скидка в процентах"
                  onChange={(e) => update({ discountStart: Number(e.target.value) })}
                />
                <span>%</span>
              </div>
            </div>

            <AdvancedSettings mobile={mobile} label="Дополнительные настройки скидки">
            <div className="apple-row">
              <div>
                <strong>Прибавка к скидке</strong>
                <small>На сколько процентов вырастет скидка после серии визитов</small>
              </div>
              <div className="apple-field">
                <input
                  type="number"
                  min="1"
                  max="90"
                  value={value.discountStep}
                  aria-label="Прибавка к скидке в процентах"
                  onChange={(e) => update({ discountStep: Number(e.target.value) })}
                />
                <span>%</span>
              </div>
            </div>

            <div className="apple-row">
              <div><strong>Через сколько визитов</strong><small>Шаг скидки после каждых N визитов</small></div>
              <div className="apple-field"><input type="number" min="1" max="100" value={value.visitsPerStep} aria-label="Визитов до прибавки скидки" onChange={(e) => update({ visitsPerStep: Number(e.target.value) })} /><span>визитов</span></div>
            </div>

            <div className="apple-row">
              <div><strong>Максимальная скидка</strong><small>Выше этого значения скидка не поднимется</small></div>
              <div className="apple-field"><input type="number" min={value.discountStart} max="90" value={value.discountMax} aria-label="Максимальная скидка в процентах" onChange={(e) => update({ discountMax: Number(e.target.value) })} /><span>%</span></div>
            </div>
            </AdvancedSettings>

            <p className="apple-config-note">
              <Info aria-hidden="true" />
              Скидка начинается с {value.discountStart}% и растёт на {value.discountStep}% после каждых {value.visitsPerStep} посещений, максимум {value.discountMax}%.
            </p>
          </>
        )}

        {value.loyaltyMode === "stamps" && (
          <>
            <div className="apple-row">
              <div>
                <strong>Посещений до награды</strong>
                <small>Чаще всего хорошо работают 5–8 посещений</small>
              </div>
              <div className="apple-slider">
                <input
                  type="range"
                  min="2"
                  max="30"
                  step="1"
                  value={value.stampsTarget}
                  aria-label="Количество посещений до награды"
                  onChange={(e) => update({ stampsTarget: Number(e.target.value) })}
                />
                <output>{value.stampsTarget}</output>
              </div>
            </div>

            <div className="apple-row is-stacked">
              <div>
                <strong>Что получит клиент</strong>
                <small>Название должно быть понятно без дополнительных объяснений</small>
              </div>
              <input
                type="text"
                value={value.stampReward}
                aria-label="Название награды"
                placeholder="Например: Бесплатная чистка зубов"
                onChange={(e) => update({ stampReward: e.target.value })}
              />
            </div>

            <p className="apple-config-note">
              <Info aria-hidden="true" />
              После выдачи награды карта начинается заново.
            </p>
          </>
        )}

      </section>

      <section className="apple-card-design" id="card-design" aria-labelledby="card-design-title">
        <div className="apple-card-design-heading">
          <div>
            <small>ШАГ 3 · ВИД КАРТЫ</small>
            <h2 id="card-design-title">Карта вашего бренда</h2>
            <p>Оформление видно в карте клиента после публикации.</p>
          </div>
          {!mobile && <button ref={desktopPreview} type="button" onClick={() => setPreviewOpen(true)}><Eye aria-hidden="true" />Предпросмотр</button>}
        </div>
        <div className="apple-card-design-layout">
          <div className="apple-card-design-fields">
            <div className="apple-card-uploads">
              <label>
                <ImageUp aria-hidden="true" />
                <span><strong>Логотип карты</strong><small>{uploading === "logo" ? "Загружаем…" : value.logoUrl ? "Заменить изображение" : "PNG, JPG или WebP"}</small></span>
                <input type="file" accept="image/png,image/jpeg,image/webp" disabled={!loaded || uploading !== null || saving} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadCardImage(file, "logo"); event.target.value = ""; }} />
              </label>
              <label>
                <ImageUp aria-hidden="true" />
                <span><strong>Фото на карту</strong><small>{uploading === "background" ? "Загружаем…" : value.backgroundUrl ? "Заменить изображение" : "PNG, JPG или WebP"}</small></span>
                <input type="file" accept="image/png,image/jpeg,image/webp" disabled={!loaded || uploading !== null || saving} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadCardImage(file, "background"); event.target.value = ""; }} />
              </label>
            </div>
            {value.backgroundUrl && <button type="button" className="apple-card-remove-photo" onClick={() => update({ backgroundUrl: "" })}>Убрать фото с карты</button>}
            <AdvancedSettings mobile={mobile} label="Дополнительные настройки оформления">
            <div className="apple-card-colors">
              <label>Основной цвет <input type="color" value={value.primaryColor || "#6352ee"} onChange={(event) => update({ primaryColor: event.target.value })} /></label>
              <label>Дополнительный цвет <input type="color" value={value.secondaryColor || "#1f3b64"} onChange={(event) => update({ secondaryColor: event.target.value })} /></label>
            </div>
            <fieldset className="apple-card-choice"><legend>Стиль фона</legend>
              {([ ["solid", "Однотонный"], ["gradient", "Градиент"], ["glass", "Стекло"] ] as const).map(([style, label]) => <label key={style}><input type="radio" name="cardStyle" checked={cardStyle === style} onChange={() => update({ cardStyle: style })} />{label}</label>)}
            </fieldset>
            <fieldset className="apple-card-choice"><legend>Текст на карте</legend>
              <label><input type="radio" name="cardTheme" checked={value.themeMode !== "light"} onChange={() => update({ themeMode: "dark" })} />Светлый</label>
              <label><input type="radio" name="cardTheme" checked={value.themeMode === "light"} onChange={() => update({ themeMode: "light" })} />Тёмный</label>
            </fieldset>
            </AdvancedSettings>
          </div>
          {!mobile && <div className="apple-card-design-preview"><span>ГЛАЗАМИ КЛИЕНТА</span>{previewCard}</div>}
        </div>
        {!mobile && actions}
      </section>
      </div>

      {mobile && <>
        <div className={styles.preview} role="tabpanel" id={`${editorId}-panel-1`} aria-labelledby={`${editorId}-tab-1`} hidden={editorTab !== 1} tabIndex={0}>{previewCard}</div>
        {actions}
      </>}

      {previewOpen && (
        <div className="program-dialog-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreviewOpen(false); }}>
          <section ref={previewDialog} className="program-preview-dialog" role="dialog" aria-modal="true" aria-labelledby="program-preview-title">
            <header>
              <div><small>ПРЕДПРОСМОТР</small><h2 id="program-preview-title">Глазами клиента</h2></div>
              <button type="button" onClick={() => setPreviewOpen(false)} aria-label="Закрыть"><X /></button>
            </header>
            {previewCard}
            <p><Check />Демонстрация: реальный баланс и имя будут индивидуальными.</p>
          </section>
        </div>
      )}

      {publishOpen && (
        <div className="program-dialog-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) setPublishOpen(false); }}>
          <section ref={publishDialog} className="program-publish-dialog" role="dialog" aria-modal="true" aria-labelledby="program-publish-title">
            <header>
              <div><small>ПРОВЕРЬТЕ ПЕРЕД ЗАПУСКОМ</small><h2 id="program-publish-title">Вы запускаете программу</h2></div>
              <button type="button" onClick={() => setPublishOpen(false)} aria-label="Закрыть"><X /></button>
            </header>
            <dl>
              <div><dt>Тип программы</dt><dd>{active.title}</dd></div>
              <div><dt>Состояние</dt><dd>{value.programEnabled ? "Активна" : "Приостановлена"}</dd></div>
              {value.loyaltyMode === "points" && (
                <>
                  <div><dt>Кэшбэк</dt><dd>{value.cashbackPercent}% с чека</dd></div>
                  <div><dt>Оплата бонусами</dt><dd>{value.maxRedeemPercent === 0 ? "Без лимита" : `до ${value.maxRedeemPercent}% чека`}</dd></div>
                  <div><dt>Срок жизни баллов</dt><dd>{value.pointsLifetimeDays === 0 ? "Не сгорают" : `${value.pointsLifetimeDays} дней`}</dd></div>
                </>
              )}
              {value.loyaltyMode === "discount" && (
                <>
                  <div><dt>Начальная скидка</dt><dd>{value.discountStart}%</dd></div>
                  <div><dt>Рост</dt><dd>+{value.discountStep}% каждые {value.visitsPerStep} посещения</dd></div>
                  <div><dt>Максимум</dt><dd>{value.discountMax}%</dd></div>
                </>
              )}
              {value.loyaltyMode === "stamps" && (
                <>
                  <div><dt>После</dt><dd>{value.stampsTarget} посещений</dd></div>
                  <div><dt>Клиент получает</dt><dd>{value.stampReward || "Награда не указана"}</dd></div>
                </>
              )}
            </dl>
            <footer>
              <button type="button" onClick={() => setPublishOpen(false)}>Вернуться к настройке</button>
              <button
                type="button"
                className="primary"
                disabled={saving || (value.loyaltyMode === "stamps" && !value.stampReward.trim())}
                onClick={() => void save()}
              >
                {saving ? "Запускаем…" : "Запустить программу"}
              </button>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}
