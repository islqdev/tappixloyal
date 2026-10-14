"use client";

import Image from "next/image";
import { useState } from "react";
import { ChartNoAxesCombined, Coffee, Expand, LayoutDashboard } from "lucide-react";
import { useMarketingLocale } from "./marketing-locale";
import styles from "./marketing-overview.module.css";

export function MarketingOverview({ dark }: { dark: boolean }) {
  const { t, locale } = useMarketingLocale();
  const [view, setView] = useState<"metrics" | "chart">("metrics");
  const theme = dark ? "dark" : "light";
  const asset = (name: string) => `/marketing/overview-v2/${name}-${theme}.webp`;

  return <figure className={styles.preview} data-testid="marketing-overview">
    <div className={styles.toolbar}>
      <span className={styles.business}><Coffee size={19} aria-hidden="true" /><strong>{t("Кофейня Лист")}</strong><span>{t("30 дней")}</span></span>
      <a href={asset("full")} target="_blank" rel="noopener noreferrer" aria-label={t("Открыть полный обзор")} title={t("Открыть полный обзор")}><span>{t("Посмотреть обзор")}</span><Expand size={18} aria-hidden="true" /></a>
    </div>
    <div className={styles.mobileViews} role="group" aria-label={t("Раздел снимка аналитики")}>
      <button type="button" aria-pressed={view === "metrics"} onClick={() => setView("metrics")}><LayoutDashboard size={17} aria-hidden="true" />{t("Показатели")}</button>
      <button type="button" aria-pressed={view === "chart"} onClick={() => setView("chart")}><ChartNoAxesCombined size={17} aria-hidden="true" />{t("График посещений")}</button>
    </div>
    <div className={styles.screen}>
      <picture>
        <source media="(max-width: 700px)" srcSet={asset(`mobile-${view}`)} />
        <Image unoptimized src={asset("desktop")} width={2376} height={1774} alt={t("Реальный интерфейс Tappix: 472 посещения, 85 новых гостей, 33 награды. Демонстрационные данные.")} />
      </picture>
    </div>
    <figcaption>{t("Интерфейс продукта, показатели демонстрационные.")}{locale === "kk" && <span lang="kk">Өнімнің орыс тіліндегі экраны.</span>}</figcaption>
  </figure>;
}
