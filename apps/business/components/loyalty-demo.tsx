"use client";

import { useEffect, useState } from "react";
import { MarketingLocaleProvider, useMarketingLocale } from "./marketing-locale";
import Image from "next/image";
import { ArrowLeft, ArrowUpRight, Check, Coffee, Gift, Plus, QrCode, RotateCcw, ShieldCheck } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import styles from "./loyalty-demo.module.css";
import { GuestRewardCelebration } from "./guest-reward-celebration";

// Plain text deliberately cannot identify a guest or open an authentication URL.
const DEMO_QR_PAYLOAD = "TAPPIX DEMO ONLY - NOT A CUSTOMER CARD";

export function LoyaltyDemo() {
  return <MarketingLocaleProvider><LoyaltyDemoContent /></MarketingLocaleProvider>;
}

function LoyaltyDemoContent() {
  const { t, locale } = useMarketingLocale();
  const [dark, setDark] = useState(false);
  useEffect(() => {
    try { setDark(localStorage.getItem("tappix-marketing-theme") === "dark"); } catch { /* Storage is optional. */ }
  }, []);
  const [visits, setVisits] = useState(4);
  const [round, setRound] = useState(0);
  const [showQR, setShowQR] = useState(false);
  const [redeemed, setRedeemed] = useState(false);
  const complete = visits === 6;
  const status = redeemed
    ? t("6 из 6. Награда выдана в демо.")
    : complete
      ? t("6 из 6. Награда доступна.")
      : locale === "kk" ? `6 келудің ${visits} орындалды. Сыйлыққа дейін тағы ${6 - visits} келу қалды.` : `${visits} из 6. ${6 - visits === 1 ? "Остался 1 визит" : "Осталось 2 визита"} до награды.`;

  function restart() {
    setRound(value => value + 1);
    setVisits(4);
    setShowQR(false);
    setRedeemed(false);
  }

  return <div className={styles.page} lang={locale} data-marketing-theme={dark ? "dark" : "light"}>
    <GuestRewardCelebration account="loyalty-demo" milestone={complete ? String(round) : null} active={!showQR && !redeemed} persist={false} title={t("Цель достигнута!")} detail={t("Награда доступна в примере")} />
    <header className={styles.header}>
      <a href="/welcome" className={styles.brand} aria-label="Tappix">
        <Image src="/tappix-mark.png" width={30} height={30} alt="" />
        Tappix
      </a>
      <span className={styles.demoLabel}>{t("Демо")}</span>
      <a className={styles.back} href="/welcome"><ArrowLeft size={18} aria-hidden="true" />{t("На главную")}</a>
    </header>

    <main className={styles.main}>
      <div className={styles.intro}>
        <h1>{t("Программа лояльности Tappix")}</h1>
        <p>{t("Без регистрации и персональных данных. Все визиты и награды здесь демонстрационные.")}</p>
      </div>

      <div className={styles.walkthrough}>
        <section className={styles.guest} aria-labelledby="demo-guest-title">
          <div className={styles.sectionHeading}><span>{t("01 / ГОСТЬ")}</span><h2 id="demo-guest-title">{t("Карта гостя")}</h2></div>
          <div className={styles.card}>
            <div className={styles.cardBrand}><Coffee size={24} aria-hidden="true" /><div><strong>{t("Кофейня Tappix")}</strong><span>{t("Демонстрационная карта")}</span></div></div>
            <h3>{t("Кофе в подарок")}</h3>
            <p className={styles.cardTerms}>{t("После 6 посещений")}</p>
            <div className={styles.stamps} aria-hidden="true">
              {Array.from({ length: 6 }, (_, index) => <span key={index} className={index < visits ? styles.filledStamp : styles.emptyStamp}>
                {index < visits ? <Check size={24} /> : index === 5 ? <Gift size={24} /> : index + 1}
              </span>)}
            </div>
            <p className={styles.progress} role="status" aria-live="polite" aria-atomic="true">{status}</p>
            <button className={styles.secondaryButton} type="button" aria-expanded={showQR} aria-controls="demo-qr" onClick={() => setShowQR(value => !value)}>
              <QrCode size={20} aria-hidden="true" />{showQR ? t("Скрыть QR") : t("Показать QR")}
            </button>
            <div id="demo-qr" className={styles.qr} hidden={!showQR}>
              {showQR && <>
                <QRCodeSVG value={DEMO_QR_PAYLOAD} size={184} marginSize={4} level="M" role="img" aria-label={t("Демонстрационный QR-код")} />
                <p>{t("Демо-код: не подходит для входа или начислений.")}</p>
                <code>{DEMO_QR_PAYLOAD}</code>
              </>}
            </div>
          </div>
        </section>

        <section className={styles.employee} aria-labelledby="demo-employee-title">
          <div className={styles.sectionHeading}><span>{t("02 / СОТРУДНИК")}</span><h2 id="demo-employee-title">{t("Визит и награда")}</h2></div>
          <div className={styles.employeeContent}>
            <div className={styles.transaction}>
              <span>{t("Текущий визит")}</span><strong>{t("Кофе")}</strong><span>{t("1 отметка на карте")}</span>
            </div>
            <div className={styles.cashierProgress} aria-label={t("Прогресс на кассе")}>{t("На карте")}<strong>{visits} {t("из 6")}</strong></div>
            <button className={styles.primaryButton} type="button" disabled={complete} onClick={() => setVisits(value => Math.min(6, value + 1))}>
              <Plus size={20} aria-hidden="true" />{t("Засчитать демо-визит")}</button>
            <div className={styles.reward}>
              <Gift size={24} aria-hidden="true" />
              <div><h3>{t("Кофе в подарок")}</h3><p>{redeemed ? t("Выдано в демо") : complete ? t("Готово к выдаче") : t("Доступно после 6 посещений")}</p></div>
            </div>
            <button className={styles.secondaryButton} type="button" disabled={!complete || redeemed} onClick={() => {
              if (complete && !redeemed) setRedeemed(true);
            }}><Check size={20} aria-hidden="true" />{t("Выдать награду")}</button>
            <button className={styles.restart} type="button" onClick={restart}><RotateCcw size={18} aria-hidden="true" />{t("Начать заново")}</button>
          </div>
        </section>
      </div>

      <footer className={styles.footer}>
        <p><ShieldCheck size={20} aria-hidden="true" /><span>{t("Демо не создаёт настоящую карту. Прогресс сбрасывается при обновлении страницы.")}</span></p>
        <a href="https://wa.me/77086288609">{t("Обсудить пилот в WhatsApp")}<ArrowUpRight size={18} aria-hidden="true" /></a>
      </footer>
    </main>
  </div>;
}
