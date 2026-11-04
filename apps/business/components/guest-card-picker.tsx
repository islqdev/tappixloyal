"use client";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Plus, RefreshCw, Search, WalletCards, X } from "lucide-react";
import { API_URL } from "@/lib/api";
import { sessionFetch } from "@/lib/session-fetch";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import styles from "./guest-card-picker.module.css";

type Card = { id: string; company: string; slug: string; points: number; visits: number };
type WalletCardsData = { cards: Card[]; verified: boolean };

function isCard(value: unknown): value is Card {
  if (!value || typeof value !== "object") return false;
  const card = value as Record<string, unknown>;
  return typeof card.id === "string" && card.id.length > 0
    && typeof card.company === "string" && card.company.trim().length > 0
    && typeof card.slug === "string"
    && typeof card.points === "number" && Number.isFinite(card.points)
    && typeof card.visits === "number" && Number.isSafeInteger(card.visits) && card.visits >= 0;
}

export function GuestCardPicker({ current }: { current: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [data, setData] = useState<WalletCardsData | null>(null);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const pending = useRef<{ controller: AbortController; timer: ReturnType<typeof setTimeout> } | null>(null);
  function cancel() {
    const request = pending.current;
    pending.current = null;
    if (request) { clearTimeout(request.timer); request.controller.abort(); }
  }
  function close() { cancel(); setOpen(false); setData(null); }
  const dialog = useDialogFocusTrap<HTMLDivElement>(open, close);
  useEffect(() => () => {
    const request = pending.current;
    pending.current = null;
    if (request) { clearTimeout(request.timer); request.controller.abort(); }
  }, []);

  async function show() {
    cancel();
    setOpen(true); setBusy(true); setError(false); setData(null); setQuery(""); setAdding(false);
    const controller = new AbortController();
    const request = { controller, timer: setTimeout(() => {
      if (pending.current !== request) return;
      pending.current = null;
      controller.abort();
      setError(true); setBusy(false);
    }, 15000) };
    pending.current = request;
    try {
      const response = await sessionFetch(API_URL, "/customer/cards", { signal: controller.signal }, "guest");
      const result = await response.json();
      controller.signal.throwIfAborted();
      if (!response.ok || result?.success !== true || !Array.isArray(result.data?.cards)
        || !result.data.cards.every(isCard) || typeof result.data.verified !== "boolean") throw new Error("Invalid cards response");
      if (pending.current === request) setData(result.data);
    } catch {
      if (pending.current === request) setError(true);
    } finally {
      clearTimeout(request.timer);
      if (pending.current === request) { pending.current = null; setBusy(false); }
    }
  }
  const visibleCards = data?.cards.filter(card => card.company.toLocaleLowerCase("ru-RU").includes(query.trim().toLocaleLowerCase("ru-RU"))) ?? [];
  const count = data?.cards.length ?? 0;
  const form = new Intl.PluralRules("ru").select(count);
  return <>
    <button className={styles.trigger} type="button" aria-label="Мои карты" aria-haspopup="dialog" aria-expanded={open} onClick={() => void show()}>
      <WalletCards aria-hidden="true" /><span>Мои карты</span><ChevronRight aria-hidden="true" />
    </button>
    {open && <div className={styles.backdrop}>
      <div ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="guest-cards-title">
        <header className={styles.heading}>
          <div><h2 id="guest-cards-title">Мои карты</h2>{data && <p>{count} {form === "one" ? "карта" : form === "few" ? "карты" : "карт"}</p>}</div>
          <button className={styles.iconButton} type="button" aria-label="Закрыть мои карты" onClick={close}><X aria-hidden="true" /></button>
        </header>
        {busy && <div role="status" className={styles.loading}><span>Загружаем карты…</span><div aria-hidden="true" /><div aria-hidden="true" /></div>}
        {error && <div role="alert" className={styles.empty}>
          <WalletCards aria-hidden="true" /><p>Не удалось загрузить карты</p>
          <button className={styles.action} type="button" onClick={() => void show()}><RefreshCw size={18} aria-hidden="true" />Повторить</button>
        </div>}
        {data && <>
          {count > 1 && <div className={styles.search}>
            <Search size={18} aria-hidden="true" />
            <input type="search" aria-label="Найти заведение" placeholder="Найти заведение" value={query} onChange={event => setQuery(event.target.value)} />
            {query && <button className={styles.iconButton} type="button" aria-label="Очистить поиск" onClick={() => setQuery("")}><X size={18} aria-hidden="true" /></button>}
          </div>}
          <ul className={styles.cards} aria-label="Карты заведений">
            {visibleCards.map(card => <li key={card.id}>
              <a href={`/customer?card=${encodeURIComponent(card.id)}`} aria-current={card.id === current ? "page" : undefined}>
                <div className={styles.cardHeading}>
                  <span className={styles.mark} aria-hidden="true">{Array.from(card.company.trim())[0]}</span>
                  <strong>{card.company}</strong>
                  {card.id === current ? <Check aria-label="Открытая карта" /> : <ChevronRight aria-hidden="true" />}
                </div>
                <dl className={styles.balances}>
                  <div><dt>Бонусы</dt><dd>{card.points.toLocaleString("ru-RU")}</dd></div>
                  <div><dt>Визиты</dt><dd>{card.visits.toLocaleString("ru-RU")}</dd></div>
                </dl>
                <span className={styles.cardFooter}>{card.id === current ? "Открыта сейчас" : "Открыть карту"}<WalletCards aria-hidden="true" size={18} /></span>
              </a>
            </li>)}
          </ul>
          {visibleCards.length === 0 && <div className={styles.empty}><WalletCards aria-hidden="true" /><p>{count ? "Заведение не найдено" : "Доступных карт пока нет"}</p></div>}
          {!data.verified && <p className={styles.notice}>Чтобы увидеть другие карты, войдите через подтверждённый Telegram или email.</p>}
          <footer className={styles.footer}>
            <button className={styles.action} type="button" aria-expanded={adding} aria-controls="guest-add-card" onClick={() => setAdding(!adding)}><Plus size={18} aria-hidden="true" />Добавить карту заведения</button>
            {adding && <p id="guest-add-card">Откройте QR или ссылку регистрации заведения. Подключите к карте тот же Telegram или email, затем войдите через него. Балансы и награды заведений хранятся отдельно.</p>}
          </footer>
        </>}
      </div>
    </div>}
  </>;
}
