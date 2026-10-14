"use client";

import { ArrowUpRight, Check, Coffee, Coins, Gift } from "lucide-react";
import { useMarketingLocale } from "./marketing-locale";
import styles from "./marketing-hero-example.module.css";

export function MarketingHeroExample({ kind }: { kind: "cashback" | "reward" }) {
  const { t } = useMarketingLocale();
  const cashback = kind === "cashback";
  return (
    <aside className={styles.example} data-kind={kind} data-testid={`hero-example-${kind}`} aria-label={cashback ? t("Пример начисления бонусов") : t("Пример готовой награды")}>
      <div className={styles.topline}>{cashback ? <Coins size={22} aria-hidden="true" /> : <Coffee size={22} aria-hidden="true" />}<span>Tappix</span></div>
      {cashback ? <>
        <span className={styles.caption}>{t("Пример начисления")}</span>
        <p className={styles.amount}>+250</p>
        <h2>{t("бонусов на карту")}</h2>
        <dl className={styles.receipt}>
          <div><dt>{t("Сумма чека")}</dt><dd>5 000 ₸</dd></div>
          <div><dt>{t("Кешбэк бонусами")}</dt><dd>5%</dd></div>
        </dl>
        <a href="#program-bonuses">{t("Условия бонусов")}<ArrowUpRight size={16} aria-hidden="true" /></a>
      </> : <>
        <span className={styles.caption}>{t("Пример награды")}</span>
        <div className={styles.gift}><Gift size={34} aria-hidden="true" /><span><Check size={12} aria-hidden="true" /></span></div>
        <h2>{t("Кофе в подарок")}</h2>
        <p className={styles.rewardNote}>{t("Шесть визитов. Награда готова.")}</p>
        <div className={styles.stamps} aria-hidden="true">{Array.from({ length: 6 }, (_, i) => <span key={i}>{i === 5 ? <Gift size={13} /> : <Check size={13} />}</span>)}</div>
        <a href="#program-visits">{t("Условия награды")}<ArrowUpRight size={16} aria-hidden="true" /></a>
      </>}
    </aside>
  );
}
