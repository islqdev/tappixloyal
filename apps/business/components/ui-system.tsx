import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { AlertCircle, CheckCircle2, Info, LockKeyhole, PackageOpen, RefreshCw } from "lucide-react";

// Плашка результата операции.
//
// До неё каждый экран держал одну строку-сообщение и рисовал её плашкой с
// зашитым тоном — зелёным фоном, галочкой, role="status". Тексты ошибок клали
// в ту же строку, и «Не удалось подключить Poster» выводилось зелёным как
// успех. Найдено на девяти состояниях в шести файлах; в Integration Hub — сразу
// восемь catch-блоков.
//
// Тон здесь обязателен параметром: `ok` нельзя не передать, поэтому вернуть
// прежнее поведение молча уже нельзя. role и aria-live выводятся из него —
// role="status" не прерывает чтение и для неудачи слишком тих.
export function ResultNotice({ notice }: { notice: { text: string; ok: boolean } | null }) {
  if (!notice) return null;
  return (
    <div
      className={`ui-notice ${notice.ok ? "is-ok" : "is-error"}`}
      role={notice.ok ? "status" : "alert"}
      aria-live={notice.ok ? "polite" : "assertive"}
    >
      {notice.ok ? <CheckCircle2 /> : <AlertCircle />}
      <span>{notice.text}</span>
    </div>
  );
}

export function PageHeader({ eyebrow, title, subtitle, leading, actions }: { eyebrow?: string; title: string; subtitle?: string; leading?: ReactNode; actions?: ReactNode }) {
  return <header className="ui-page-header">
    {leading}
    <div className="ui-page-heading">{eyebrow&&<span>{eyebrow}</span>}<h1>{title}</h1>{subtitle&&<p>{subtitle}</p>}</div>
    {actions&&<div className="ui-page-actions">{actions}</div>}
  </header>;
}

export function SectionHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <header className="ui-section-header"><div><h2>{title}</h2>{description&&<p>{description}</p>}</div>{action}</header>;
}

export function StatusBadge({ tone="neutral", children }: { tone?: "neutral"|"success"|"warning"|"danger"|"locked"; children: ReactNode }) {
  return <span className={`ui-status ui-status-${tone}`}>{tone==="locked"&&<LockKeyhole/>}{children}</span>;
}

export function InfoCallout({ title, children, tone="info" }: { title: string; children: ReactNode; tone?: "info"|"success"|"warning" }) {
  const Icon=tone==="success"?CheckCircle2:tone==="warning"?AlertCircle:Info;
  return <aside className={`ui-callout ui-callout-${tone}`}><Icon/><div><strong>{title}</strong><p>{children}</p></div></aside>;
}

export function EmptyState({ icon:Icon=PackageOpen, title, description, action }: { icon?:LucideIcon; title:string; description:string; action?:ReactNode }) {
  return <div className="ui-empty"><span><Icon/></span><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export function ErrorState({ title="Не удалось загрузить данные", description, retry }: { title?:string; description?:string; retry?:()=>void }) {
  return <div className="ui-error" role="alert"><span><AlertCircle/></span><h3>{title}</h3>{description&&<p>{description}</p>}{retry&&<button type="button" onClick={retry}><RefreshCw/>Повторить</button>}</div>;
}

export function Skeleton({ lines=3 }: { lines?:number }) {
  return <div className="ui-skeleton" aria-label="Загрузка" aria-busy="true">{Array.from({length:lines},(_,index)=><i key={index}/>)}</div>;
}
