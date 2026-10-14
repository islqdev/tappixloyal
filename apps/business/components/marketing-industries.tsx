"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Car, Check, Coffee, Croissant, Gift, Pause, Play, Scissors } from "lucide-react";
import { useMarketingLocale } from "./marketing-locale";
import styles from "./marketing-industries.module.css";

export function IndustryExamples() {
  const { t } = useMarketingLocale();
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(true);
  const [visible, setVisible] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  const [hovered, setHovered] = useState(false);
  const root = useRef<HTMLElement>(null);
  const industries = [
    { icon: Coffee, name: t("Кофейня"), reward: t("Кофе в подарок"), color: "coffee" },
    { icon: Croissant, name: t("Пекарня"), reward: t("Выпечка в подарок"), color: "bakery" },
    { icon: Scissors, name: t("Салон"), reward: t("Уход в подарок"), color: "salon" },
    { icon: Car, name: t("Автомойка"), reward: t("Дополнительный уход"), color: "wash" },
  ];
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const updateMotion = () => setReduced(media?.matches ?? true);
    const updateVisibility = () => setPageVisible(!document.hidden);
    updateMotion();
    updateVisibility();
    media?.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateVisibility);
    const observer = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(entries => setVisible(entries[0].isIntersecting), { threshold: 0.3 }) : null;
    if (root.current) observer?.observe(root.current);
    return () => {
      media?.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateVisibility);
      observer?.disconnect();
    };
  }, []);
  const playing = !paused && !reduced && visible && pageVisible && !hovered;
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setActive(value => (value + 1) % 4), 4500);
    return () => window.clearInterval(timer);
  }, [playing]);
  const current = industries[active];
  const Icon = current.icon;

  return <section ref={root} id="industries" className={styles.section} aria-labelledby="industries-title" data-testid="industries" data-playing={playing} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
    <div className={styles.inner}>
      <div className={styles.intro}>
        <h2 id="industries-title">{t("Для мест, куда возвращаются")}</h2>
        <p>{t("Вы выбираете награду. Гость видит, сколько осталось до неё.")}</p>
        <a href="/welcome/features#examples">{t("Пример программы")}<ArrowUpRight size={18} aria-hidden="true" /></a>
      </div>
      <div className={styles.showcase} data-industry={current.color}>
        <div key={active} className={styles.stage} data-testid="industry-stage">
          <div className={styles.object} aria-hidden="true"><Icon strokeWidth={1.4} /><span><Check size={15} /></span></div>
          <div className={styles.description}><span>{current.name}</span><h3>{current.reward}</h3><div className={styles.stamps} aria-hidden="true">{[0, 1, 2, 3].map(index => <span key={index}><Check size={14} /></span>)}<span><Gift size={17} /></span></div></div>
        </div>
        <div className={styles.controls}>
          <div className={styles.choices} role="group" aria-label={t("Тип заведения")}>
            {industries.map(({ icon: ItemIcon, name }, index) => <button key={index} type="button" aria-pressed={active === index} onClick={() => { setActive(index); setPaused(true); }}><ItemIcon size={20} aria-hidden="true" /><span>{name}</span></button>)}
          </div>
          {!reduced && <button className={styles.pause} type="button" onClick={() => setPaused(value => !value)} aria-label={paused ? t("Продолжить смену заведений") : t("Приостановить смену заведений")} title={paused ? t("Продолжить смену заведений") : t("Приостановить смену заведений")}>{paused ? <Play size={17} /> : <Pause size={17} />}</button>}
        </div>
      </div>
    </div>
  </section>;
}
