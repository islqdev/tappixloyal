"use client";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, FileText, Moon, Sun } from "lucide-react";
import { legalDocuments, LEGAL_VERSION } from "@/lib/legal-documents";
import styles from "./marketing-home.module.css";
import legal from "./legal-document.module.css";

export function LegalDocument({ document }: { document: string }) {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    try { setDark(localStorage.getItem("tappix-marketing-theme") === "dark"); } catch { /* Appearance works without storage. */ }
  }, []);
  const doc = legalDocuments[document];
  return <div className={`${styles.page} ${legal.page}`} lang="ru" data-marketing-theme={dark ? "dark" : "light"}>
    <header className={legal.header}>
      <Link className={styles.brand} href="/welcome"><Image src="/tappix-mark.png" alt="" width={32} height={32} />Tappix</Link>
      <Link href="/welcome"><ArrowLeft size={17} aria-hidden="true" />На главную</Link>
      <button className={styles.themeButton} type="button" aria-label={dark ? "Включить светлую тему" : "Включить тёмную тему"} onClick={() => {
        setDark(!dark);
        try { localStorage.setItem("tappix-marketing-theme", dark ? "light" : "dark"); } catch { /* Appearance works without storage. */ }
      }}>{dark ? <Sun size={20} /> : <Moon size={20} />}</button>
    </header>
    <div className={legal.layout}>
      <nav aria-label="Документы"><strong><FileText size={18} aria-hidden="true" />Документы</strong>
        {Object.entries(legalDocuments).map(([slug, item]) => <Link href={`/legal/${slug}`} key={slug} aria-current={slug === document ? "page" : undefined}>{item.title}</Link>)}
      </nav>
      <main>
        <span className={styles.kicker}>АРХИВНЫЙ ПРОЕКТ · 14 СЕНТЯБРЯ 2026</span>
        <h1>{doc.title}</h1>
        <aside className={legal.notice}><strong>Предварительная версия</strong><p>Восстановлена из истории проекта. Текст описывает прежнюю тестовую версию и не утверждён для публичного запуска. Это не действующая оферта; сведения об операторе, обработке данных и работе сервиса требуют актуализации.</p></aside>
        {doc.sections.map(item => <section key={item.title}><h2>{item.title}</h2><p>{item.text}</p></section>)}
        <footer><span>Версия: {LEGAL_VERSION}</span><a href="mailto:hello@tappix.kz">hello@tappix.kz</a></footer>
      </main>
    </div>
  </div>;
}
