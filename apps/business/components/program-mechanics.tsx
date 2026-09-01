"use client";
import { useEffect, useRef, useState } from "react";
import { Check, Coins, Eye, Gift, Info, Percent, QrCode, Save, Stamp, X } from "lucide-react";
import { api } from "@/lib/api";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";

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
  [key: string]: unknown;
};

// Значения по умолчанию совпадают с прежним поведением: нулевой кэшбэк означает
// плоское начисление из loyalty_rules, нулевой потолок — списание без ограничения.
const defaults: Settings = {
  loyaltyMode: "points",
  programEnabled: true,
  cashbackPercent: 5,
  pointsLifetimeDays: 180,
  maxRedeemPercent: 50,
  stampsTarget: 6,
  stampReward: "Подарок",
  discountValue: 10,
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
    hint: "Клиенты получают баллы за покупки и тратят их при следующих визитах — это повышает LTV и возвращаемость.",
  },
  {
    id: "discount" as const,
    Icon: Percent,
    title: "Фиксированная скидка",
    short: "Скидка",
    hint: "Клиенты получают мгновенную скидку на чек — это стимулирует быструю покупку.",
  },
  {
    id: "stamps" as const,
    Icon: Stamp,
    title: "Подарок за визиты",
    short: "Штампы",
    hint: "Клиент приходит несколько раз и получает подарок — хорошо работает в кафе, салонах и стоматологиях.",
  },
];

const money = new Intl.NumberFormat("ru-RU");

export function ProgramMechanics() {
  const [value, setValue] = useState<Settings>(defaults);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const segments = useRef<(HTMLButtonElement | null)[]>([]);
  const previewDialog = useDialogFocusTrap<HTMLElement>(previewOpen, () => setPreviewOpen(false));
  const publishDialog = useDialogFocusTrap<HTMLElement>(publishOpen, () => setPublishOpen(false));

  useEffect(() => {
    api<Partial<Settings>>("/settings/guest-portal")
      .then((saved) => setValue({ ...defaults, ...saved }))
      .catch((e) => setMessage(e.message));
  }, []);

  function update(patch: Partial<Settings>) {
    setValue((current) => ({ ...current, ...patch }));
    setDirty(true);
    setMessage("");
  }

  async function save() {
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

  const active = modes.find((mode) => mode.id === value.loyaltyMode) ?? modes[0];
  const accent = value.primaryColor || "var(--accent)";

  const previewCard = (
    <div className="phone-preview">
      <div className="phone-top"><i /><i /><i /></div>
      <div className="mini-pass" style={{ "--pass-accent": accent } as React.CSSProperties}>
        <header>
          <span>D</span>
          <strong>Dentline</strong>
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
            <strong>{value.discountValue}%</strong>
            <p>{value.discountMinCheck > 0 ? `От ${money.format(value.discountMinCheck)} ₸` : "На любой чек"}</p>
          </div>
        )}
        <footer>
          <div><small>УЧАСТНИК</small><strong>Мадина</strong></div>
          <b><QrCode /></b>
        </footer>
      </div>
    </div>
  );

  return (
    <div className="apple-loyalty">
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
              ? `Клиенты видят карту и получают ${active.short.toLowerCase()} на каждой покупке.`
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
            onClick={() => update({ programEnabled: !value.programEnabled })}
          />
        </div>
      </header>

      <section className="apple-mode">
        <small>Основной сценарий</small>
        <h3>За что клиент будет возвращаться?</h3>
        <div className="apple-segmented" role="radiogroup" aria-label="Тип программы лояльности">
          {modes.map((mode, index) => (
            <button
              key={mode.id}
              type="button"
              role="radio"
              aria-checked={value.loyaltyMode === mode.id}
              tabIndex={value.loyaltyMode === mode.id ? 0 : -1}
              ref={(element) => { segments.current[index] = element; }}
              onKeyDown={(event) => onSegmentKey(event, index)}
              onClick={() => update({ loyaltyMode: mode.id })}
            >
              <mode.Icon aria-hidden="true" />
              {mode.title}
            </button>
          ))}
        </div>
        {/* aria-live: смена режима меняет и подсказку, и состав полей ниже —
            без объявления это изменение проходит мимо скринридера. */}
        <p className="apple-mode-hint" aria-live="polite">{active.hint}</p>
      </section>

      <section className="apple-config">
        <header>
          <h3>Настройки: {active.title}</h3>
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

            <p className="apple-config-note">
              <Info aria-hidden="true" />
              При чеке 10 000 ₸ клиент получит {money.format(Math.round(10000 * value.cashbackPercent / 100))} баллов
              и сможет оплатить баллами{" "}
              {value.maxRedeemPercent === 0 ? "весь чек" : `до ${money.format(10000 * value.maxRedeemPercent / 100)} ₸`}.
            </p>
          </>
        )}

        {value.loyaltyMode === "discount" && (
          <>
            <div className="apple-row">
              <div>
                <strong>Размер скидки</strong>
                <small>Применяется к каждому чеку участника программы</small>
              </div>
              <div className="apple-field">
                <input
                  type="number"
                  min="0"
                  max="90"
                  value={value.discountValue}
                  aria-label="Размер скидки в процентах"
                  onChange={(e) => update({ discountValue: Number(e.target.value) })}
                />
                <span>%</span>
              </div>
            </div>

            <div className="apple-row">
              <div>
                <strong>Минимальная сумма чека</strong>
                <small>Скидка применится начиная с этой суммы. 0 — без ограничения</small>
              </div>
              <div className="apple-field is-wide">
                <input
                  type="number"
                  min="0"
                  step="100"
                  value={value.discountMinCheck}
                  aria-label="Минимальная сумма чека для скидки"
                  onChange={(e) => update({ discountMinCheck: Number(e.target.value) })}
                />
                <span>₸</span>
              </div>
            </div>

            <p className="apple-config-note">
              <Info aria-hidden="true" />
              {value.discountMinCheck > 0
                ? `С чека ${money.format(value.discountMinCheck)} ₸ клиент заплатит ${money.format(Math.round(value.discountMinCheck * (100 - value.discountValue) / 100))} ₸.`
                : `С чека 10 000 ₸ клиент заплатит ${money.format(Math.round(10000 * (100 - value.discountValue) / 100))} ₸.`}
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

        <div className="apple-actions">
          <span role="status">{message || (dirty ? "Есть неопубликованные изменения" : "Все изменения опубликованы")}</span>
          <button type="button" onClick={() => setPreviewOpen(true)}>
            <Eye aria-hidden="true" />Показать глазами клиента
          </button>
          <button
            type="button"
            className="is-primary"
            disabled={saving || !dirty}
            onClick={() => setPublishOpen(true)}
          >
            <Save aria-hidden="true" />Опубликовать
          </button>
        </div>
      </section>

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
                  <div><dt>Скидка</dt><dd>{value.discountValue}%</dd></div>
                  <div><dt>Минимальный чек</dt><dd>{value.discountMinCheck > 0 ? `${money.format(value.discountMinCheck)} ₸` : "Без ограничения"}</dd></div>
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
