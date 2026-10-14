"use client";

import { useMarketingLocale } from "./marketing-locale";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, BatteryFull, Check, Coffee, Coins, CreditCard, Gift, History, Nfc, Pause, Play, Percent, QrCode, RotateCcw, ScanLine, ShieldCheck, Signal, Wifi, X } from "lucide-react";
import styles from "./marketing-showcase.module.css";
import { GuestRewardCelebration } from "./guest-reward-celebration";

export function ProductHero() {
  const { t } = useMarketingLocale();
  const sceneRef = useRef<HTMLElement>(null);
  const [motionPaused, setMotionPaused] = useState(false);
  const [motionAllowed, setMotionAllowed] = useState(false);
  const [inView, setInView] = useState(false);
  const [pageVisible, setPageVisible] = useState(true);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const updateMotion = () => setMotionAllowed(media ? !media.matches : false);
    const updateVisibility = () => setPageVisible(!document.hidden);
    updateMotion();
    updateVisibility();
    media?.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateVisibility);
    const observer = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(entries => setInView(entries[0].isIntersecting), { threshold: 0.15 }) : null;
    if (sceneRef.current) observer?.observe(sceneRef.current);
    return () => {
      media?.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateVisibility);
      observer?.disconnect();
    };
  }, []);
  const [qrOpen, setQrOpen] = useState(false);
  const [visits, setVisits] = useState(4);
  const [round, setRound] = useState(0);
  const [mode, setMode] = useState<"visits" | "bonuses" | "discount">("visits");
  const [credited, setCredited] = useState(false);
  const [discounted, setDiscounted] = useState(false);
  const remaining = visits === 6 ? t("Награда доступна в примере") : visits === 5 ? t("Ещё 1 посещение") : t("Ещё 2 посещения");
  const isVisits = mode === "visits";
  const title = isVisits ? t("Кофе в подарок") : mode === "bonuses" ? (credited ? "1 500" : "1 250") : "10%";
  const subtitle = isVisits ? remaining : mode === "bonuses" ? t("бонусов на карте") : t("Скидка постоянного гостя");
  const eyebrow = isVisits ? t("ВАША СЛЕДУЮЩАЯ НАГРАДА") : mode === "bonuses" ? t("ВАШ БОНУСНЫЙ БАЛАНС") : t("ВАША ПРИВИЛЕГИЯ");
  const benefit = isVisits ? t("Кофе в подарок после 6-го визита") : mode === "bonuses" ? t("5% от покупки возвращаются бонусами") : t("500 ₸ экономии с покупки на 5 000 ₸");
  const receipt = isVisits ? remaining : mode === "bonuses" ? (credited ? t("Начислено: 250 бонусов") : t("Покупка: 5 000 ₸ · бонусы: 5%")) : (discounted ? t("К оплате: 4 500 ₸") : t("Покупка: 5 000 ₸ · скидка: 10%"));
  const action = isVisits ? t("Добавить пробный визит") : mode === "bonuses" ? t("Начислить 250 бонусов") : t("Применить скидку");
  const done = isVisits ? visits === 6 : mode === "bonuses" ? credited : discounted;
  function applyExample() {
    if (isVisits) setVisits(value => Math.min(6, value + 1));
    else if (mode === "bonuses") setCredited(true);
    else setDiscounted(true);
  }
  function resetExample() { setVisits(4); setCredited(false); setDiscounted(false); setRound(value => value + 1); }
  const qrButton = useRef<HTMLButtonElement>(null);
  function closeQr() { setQrOpen(false); qrButton.current?.focus(); }
  return <section ref={sceneRef} className={styles.productScene} data-mode={mode} data-motion={motionAllowed && inView && pageVisible && !motionPaused && !qrOpen ? "playing" : "paused"} data-testid="product-scene" aria-label={t("Карта Tappix в телефоне")}>
    <GuestRewardCelebration account="hero-demo" milestone={visits === 6 ? String(round) : null} active={!qrOpen && isVisits} persist={false} title={t("Цель достигнута!")} detail={t("Награда доступна в примере")} />
    <div className={styles.sceneToolbar}>
      <span>{t("Одна карта. Разные поводы вернуться.")}</span>
      <div className={styles.programSwitch} role="group" aria-label={t("Пример программы лояльности")}>
        <button type="button" aria-pressed={isVisits} onClick={() => setMode("visits")}><Gift size={17} aria-hidden="true" />{t("Визиты")}</button>
        <button type="button" aria-pressed={mode === "bonuses"} onClick={() => setMode("bonuses")}><Coins size={17} aria-hidden="true" />{t("Бонусы")}</button>
        <button type="button" aria-pressed={mode === "discount"} onClick={() => setMode("discount")}><Percent size={17} aria-hidden="true" />{t("Скидка")}</button>
      </div>
      {motionAllowed && <button type="button" className={styles.motionButton} aria-label={motionPaused ? t("Включить анимацию телефона") : t("Приостановить анимацию телефона")} title={motionPaused ? t("Включить анимацию телефона") : t("Приостановить анимацию телефона")} onClick={() => setMotionPaused(value => !value)}>{motionPaused ? <Play size={17} /> : <Pause size={17} />}</button>}
    </div>
    <div className={styles.heroStage}>
    <div className={styles.rewardComposition}>
    <div className={styles.rewardDeck}>
    <div className={styles.rewardPreview} key={mode}>
      <div className={styles.rewardBrand}><Coffee size={22} aria-hidden="true" /><span>{t("Кофейня Лист")}</span><Image src="/tappix-mark.png" alt="Tappix" width={28} height={28} /></div>
      <span className={styles.rewardEyebrow}>{eyebrow}</span>
      <h2>{title}</h2>
      <p>{subtitle}</p>
      {isVisits ? <div className={styles.heroStamps} aria-label={`${visits} / 6`}>{Array.from({ length: 6 }, (_, i) => <span key={`${i}:${i < visits}`} data-complete={i < visits} data-gift={i === 5}>{i === 5 ? <Gift aria-hidden="true" /> : i < visits ? <Check aria-hidden="true" /> : "5"}</span>)}</div> : <div className={styles.programBenefit}>{mode === "bonuses" ? <Coins aria-hidden="true" /> : <Percent aria-hidden="true" />}<span>{benefit}</span></div>}
      <a href="#product">{t("Посмотреть карту")}<ArrowUpRight size={18} aria-hidden="true" /></a>
    </div>
    </div>
    <div className={styles.visitReceipt}>
      <span className={styles.receiptIcon}>{visits === 6 ? <Gift aria-hidden="true" /> : <ScanLine aria-hidden="true" />}</span>
      <div><strong>{isVisits ? t("От визита до подарка") : t("Покупка в примере")}</strong><span role="status" aria-live="polite">{receipt}</span></div>
      <b>{isVisits ? visits : mode === "bonuses" ? "+250" : "−500"}{isVisits && <small> / 6</small>}</b>
    </div>
    <div className={styles.tryVisit}>
      <button type="button" disabled={done} onClick={applyExample}><Check size={18} aria-hidden="true" />{action}</button>
      <button type="button" aria-label={t("Повторить пример карты")} title={t("Повторить пример карты")} onClick={resetExample}><RotateCcw size={19} aria-hidden="true" /></button>
    </div>
    <p className={styles.exampleCaption}>{t("Пример программы. Условия задаёт заведение.")}</p>
    </div>
    <div className={styles.phoneDock}>
    <div className={styles.nfcTag} aria-hidden="true"><Nfc size={29} strokeWidth={1.5} /><span>NFC</span><i /><i /></div>
    <div className={styles.phone} data-testid="hero-phone" onKeyDown={event => { if (event.key === "Escape" && qrOpen) closeQr(); }}>
      <div className={styles.phoneScreen}>
        <div className={styles.statusBar} aria-hidden="true"><span>9:41</span><div className={styles.dynamicIsland} /><span><Signal size={12} /><Wifi size={12} /><BatteryFull size={17} /></span></div>
        <div className={styles.phoneContent}>
          <div className={styles.phoneHeader}><Image src="/tappix-mark.png" alt="" width={25} height={25} /><strong>Tappix</strong><span>{t("Карта гостя")}</span></div>
          <div className={styles.greeting}><span>{t("Добрый день")}</span><strong>{t("Мадина")}</strong><span className={styles.avatar}>{t("М")}</span></div>
          <div className={styles.phoneReward} key={mode}>
            <div className={styles.phoneRewardBrand}><Coffee size={17} aria-hidden="true" /><span>{t("Кофейня Лист")}</span></div>
            <small>{eyebrow}</small>
            <strong>{title}</strong><span>{subtitle}</span>
            {isVisits ? <div className={styles.smallStamps} aria-hidden="true">{[0,1,2,3,4,5].map(i => <span key={`${i}:${i < visits}`} data-complete={i < visits} data-gift={i === 5}>{i === 5 ? <Gift size={15} /> : i < visits ? <Check size={15} /> : "5"}</span>)}</div> : <div className={styles.phoneProgramIcon} aria-hidden="true">{mode === "bonuses" ? <Coins size={25} /> : <Percent size={25} />}</div>}
          </div>
          <div className={styles.phoneBenefit}><span><Gift size={20} aria-hidden="true" /></span><div><strong>{isVisits ? t("Ваша награда") : t("Условия программы")}</strong><small>{benefit}</small></div></div>
          <div className={styles.phoneHistory} id="hero-phone-history"><h3>{isVisits ? t("Последний визит") : t("Последняя покупка")}</h3><div><span><Check size={17} aria-hidden="true" /></span><p><strong>{isVisits ? t("Визит отмечен") : t("Кофейня Лист")}</strong><small>{t("Сегодня, 09:41")}</small></p><b key={`${mode}:${visits}:${credited}:${discounted}`}>{isVisits ? "+1" : mode === "bonuses" ? (credited ? "+250" : "5 000 ₸") : (discounted ? "4 500 ₸" : "5 000 ₸")}</b></div><span>{isVisits ? `${visits} / 6` : receipt}</span></div>
        </div>
        <nav className={styles.phoneNavigation} aria-label={t("Навигация примера карты")}>
          <Link href="/demo"><CreditCard size={18} aria-hidden="true" /><span>{t("Карта гостя")}</span></Link>
          <button ref={qrButton} className={styles.phoneQr} type="button" aria-label={qrOpen ? t("Скрыть QR в примере") : t("Показать QR в примере")} aria-expanded={qrOpen} aria-controls="hero-qr-preview" onClick={() => setQrOpen(!qrOpen)}><QrCode size={24} aria-hidden="true" /><span>QR</span></button>
          <a href="#hero-phone-history"><History size={18} aria-hidden="true" /><span>{t("История")}</span></a>
        </nav>
        <span className={styles.phoneHome} aria-hidden="true" />
        {qrOpen && <div className={styles.qrSheet} id="hero-qr-preview"><button type="button" aria-label={t("Закрыть пример QR")} onClick={closeQr}><X size={19} /></button><QrCode size={120} aria-hidden="true" /><strong>{t("Пример QR")}</strong><small>{t("Рабочий код доступен в карте гостя.")}</small></div>}
      </div>
    </div>
    </div>
  </div></section>;
}

export function ProductShowcase() {
  const { t, locale } = useMarketingLocale();
  return <figure className={styles.productFigure}>
    <Image className={styles.productScreen} src="/marketing/wallet-demo.png" alt={t("Экран карты Tappix: прогресс, награда и доступ к карте на кассе")} width={430} height={900} sizes="(max-width: 380px) 90vw, 300px" />
    <figcaption>
      {locale === "kk" && <span lang="kk">Өнімнің орыс тіліндегі экраны.</span>}
      <Link href="/demo">{t("Открыть пример карты")}<ArrowUpRight size={18} aria-hidden="true" /></Link>
    </figcaption>
  </figure>;
}

export function RegistrationDisplay() {
  const { t } = useMarketingLocale();
  return <figure className={styles.registration}>
    <div className={styles.printStand}>
      <span className={styles.standBrand}>Tappix <Coffee size={24} aria-hidden="true" /></span>
      <strong>{t("Ваш следующий кофе")}<br />{t("может быть подарком.")}</strong>
      <QrCode className={styles.standQr} aria-hidden="true" />
      <span>{t("Карта вашего заведения")}</span>
    </div>
    <figcaption><ScanLine size={22} aria-hidden="true" /><span><strong>{t("Один QR у стойки")}</strong><small>{t("Макет. Рабочий QR создаётся для заведения.")}</small></span></figcaption>
  </figure>;
}

export function CashierDemo() {
  const { t } = useMarketingLocale();
  const [confirmed, setConfirmed] = useState(false);
  return <div className={styles.cashierScene}>
    <section className={styles.cashier} aria-label={t("Пример рабочего места сотрудника")}>
      <div className={styles.cashierTop}><span>{t("Tappix / касса")}</span><ScanLine size={22} aria-hidden="true" /></div>
      <div className={styles.customer}><span>{t("М")}</span><div><strong>{t("Мадина")}</strong><small>{t("Демонстрационный гость")}</small></div><ShieldCheck size={25} aria-hidden="true" /></div>
      <div className={styles.cashierProgress} role="status" aria-live="polite"><strong>{confirmed ? 5 : 4}<span> / 6</span></strong><span>{confirmed ? t("5 из 6 посещений") : t("4 из 6 посещений")}</span></div>
      <div className={styles.progressTrack} aria-hidden="true">{Array.from({length:6}, (_, i) => <span key={i} data-filled={i < (confirmed ? 5 : 4)} />)}</div>
      <p className={styles.cashierReward}><Gift size={21} aria-hidden="true" />{t("Кофе в подарок после 6-го визита")}</p>
      <button className={styles.confirm} type="button" disabled={confirmed} onClick={() => setConfirmed(true)}><Check size={20} aria-hidden="true" />{confirmed ? t("Визит отмечен") : t("Отметить визит в примере")}</button>
      <div className={styles.cashierBottom}><span>{t("Пример без записи в базу")}</span><button type="button" title={t("Повторить пример кассы")} aria-label={t("Повторить пример кассы")} onClick={() => setConfirmed(false)}><RotateCcw size={19} aria-hidden="true" /></button></div>
    </section>
  </div>;
}
