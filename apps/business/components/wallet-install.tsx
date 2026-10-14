"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import styles from "./telegram-connect.module.css";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

export function WalletInstall() {
  const [prompt, setPrompt] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    setInstalled(window.matchMedia?.("(display-mode: standalone)").matches ?? false);
    const ready = (event: Event) => { event.preventDefault(); setPrompt(event as InstallEvent); };
    const done = () => { setInstalled(true); setPrompt(null); };
    window.addEventListener("beforeinstallprompt", ready);
    window.addEventListener("appinstalled", done);
    return () => { window.removeEventListener("beforeinstallprompt", ready); window.removeEventListener("appinstalled", done); };
  }, []);
  if (installed) return null;
  async function install() {
    if (!prompt) { setHelp(!help); return; }
    try { await prompt.prompt(); await prompt.userChoice; }
    catch { setHelp(true); }
    finally { setPrompt(null); }
  }
  return <section className={styles.connection} aria-label="Карта на главном экране">
    <Download aria-hidden="true" />
    <div className={styles.copy}><strong>Карта под рукой</strong>
      {help && <p>На iPhone: откройте карту в Safari, нажмите «Поделиться» → «На экран Домой». На Android: в меню браузера выберите «Установить приложение» или «Добавить на главный экран», если этот пункт доступен. Для загрузки карты нужен интернет.</p>}
    </div>
    <button type="button" className={styles.secondary} onClick={() => void install()}>На главный экран</button>
  </section>;
}
