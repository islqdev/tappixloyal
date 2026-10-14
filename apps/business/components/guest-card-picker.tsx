"use client";
import { useState } from "react";
import { Check, ChevronRight, RefreshCw, WalletCards, X } from "lucide-react";
import { API_URL } from "@/lib/api";
import { sessionFetch } from "@/lib/session-fetch";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import styles from "./guest-card-picker.module.css";

type Card = { id: string; company: string; slug: string; points: number; visits: number };
export function GuestCardPicker({ current }: { current: string }) {
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(false);
  const [data,setData]=useState<{cards:Card[];verified:boolean}|null>(null);
  const dialog=useDialogFocusTrap<HTMLDivElement>(open,()=>setOpen(false));
  async function show() {
    setOpen(true);setBusy(true);setError(false);setData(null);
    try {
      const response=await sessionFetch(API_URL,"/customer/cards",{},"guest");
      const result=await response.json();
      if(!response.ok || !result.success || !Array.isArray(result.data?.cards) || typeof result.data?.verified!=="boolean")throw new Error();
      setData(result.data);
    }catch{setError(true);}finally{setBusy(false);}
  }
  return <>
    <button type="button" title="Мои карты" aria-label="Мои карты" onClick={()=>void show()}><WalletCards aria-hidden="true"/></button>
    {open && <div className={styles.backdrop}><div ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="guest-cards-title">
      <header><h2 id="guest-cards-title">Мои карты</h2><button type="button" aria-label="Закрыть мои карты" onClick={()=>setOpen(false)}><X aria-hidden="true"/></button></header>
      {busy && <p role="status">Загружаем карты…</p>}
      {error && <div role="alert"><p>Не удалось загрузить карты</p><button type="button" onClick={()=>void show()}><RefreshCw size={18}/> Повторить</button></div>}
      {data && <>
        <div className={styles.cards}>{data.cards.map(card=><a key={card.id} href={`/customer?card=${encodeURIComponent(card.id)}`} aria-current={card.id===current?"page":undefined}>
          <span className={styles.mark}><WalletCards aria-hidden="true"/></span>
          <span><strong>{card.company}</strong><small>Бонусы: {card.points.toLocaleString("ru-RU")} · Визиты: {card.visits.toLocaleString("ru-RU")}</small></span>
          {card.id===current?<Check aria-label="Открытая карта"/>:<ChevronRight aria-hidden="true"/>}
        </a>)}</div>
        {data.cards.length===0 && <p>Доступных карт пока нет</p>}
        {!data.verified && <p>Чтобы увидеть другие карты, войдите через подтверждённый Telegram или email.</p>}
        <details><summary>Добавить карту заведения</summary><p>Откройте QR или ссылку регистрации заведения. Подключите к карте тот же Telegram или email, затем войдите через него. Балансы и награды заведений хранятся отдельно.</p></details>
      </>}
    </div></div>}
  </>;
}
