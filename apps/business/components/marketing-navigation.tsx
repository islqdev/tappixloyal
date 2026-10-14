"use client";

import Image from "next/image";
import Link from "next/link";
import { CircleHelp, House, Layers, Wallet } from "lucide-react";
import { useMarketingLocale } from "./marketing-locale";
import styles from "./marketing-navigation.module.css";

export type MarketingSection = "home" | "features" | "pricing" | "guests" | "help";

export function MarketingFooter({ section }: { section: MarketingSection }) {
  const { t } = useMarketingLocale();
  const items = [
    { href: "/welcome", label: t("Главная"), icon: House, active: section === "home" },
    { href: "/welcome/features", label: t("Возможности"), icon: Layers, active: section === "features" },
    { href: "/welcome/pricing", label: t("Стоимость"), icon: Wallet, active: section === "pricing" },
    { href: "/welcome/help", label: t("Помощь"), icon: CircleHelp, active: section === "help" },
  ];
  return <>
    <footer className={styles.footer}>
      <div className={styles.grid}>
        <div className={styles.identity}>
          <Link className={styles.brand} href="/welcome"><Image src="/tappix-mark.png" alt="" width={32} height={32} />Tappix</Link>
          <p>{t("Цифровая карта и программа лояльности для бизнеса.")}</p>
          <a href="https://wa.me/77086288609" target="_blank" rel="noopener noreferrer">+7 708 628 86 09</a>
          <a href="mailto:hello@tappix.kz">hello@tappix.kz</a>
        </div>
        <nav aria-label={t("Для бизнеса")}>
          <strong>{t("Для бизнеса")}</strong>
          <Link href="/welcome/features" aria-current={section === "features" ? "page" : undefined}>{t("Возможности")}</Link>
          <Link href="/welcome/pricing" aria-current={section === "pricing" ? "page" : undefined}>{t("Стоимость")}</Link>
          <Link href="/demo">{t("Демо")}</Link>
          <Link href="/login">{t("Вход для бизнеса")}</Link>
        </nav>
        <nav aria-label={t("Гостям")}>
          <strong>{t("Гостям")}</strong>
          <Link href="/welcome/guests" aria-current={section === "guests" ? "page" : undefined}>{t("Карта гостя")}</Link>
          <Link href="/welcome/guests#access">{t("Доступ и восстановление")}</Link>
          <Link href="/welcome/features#examples">{t("Примеры программ")}</Link>
        </nav>
        <nav aria-label={t("Поддержка")}>
          <strong>{t("Поддержка")}</strong>
          <Link href="/welcome/help" aria-current={section === "help" ? "page" : undefined}>{t("Помощь")}</Link>
          <Link href="/welcome/help#guides">{t("Памятки")}</Link>
          <Link href="/welcome/pricing#budget">{t("Бюджет наград")}</Link>
          <a href="https://wa.me/77086288609" target="_blank" rel="noopener noreferrer">{t("Написать в WhatsApp")}</a>
        </nav>
        <nav aria-label={t("Документы")}>
          <strong>{t("Документы")}</strong>
          <Link href="/legal/privacy">{t("Политика конфиденциальности")}</Link>
          <Link href="/legal/terms">{t("Условия использования")}</Link>
          <Link href="/legal/consent">{t("Обработка персональных данных")}</Link>
          <Link href="/legal/cookies">{t("Cookie и хранилище браузера")}</Link>
        </nav>
      </div>
      <div className={styles.bottom}><span>© {new Date().getFullYear()} Tappix</span><span>{t("Для мест, куда возвращаются")}</span></div>
    </footer>
    <nav className={styles.mobileNav} aria-label={t("Быстрая навигация")}>
      {items.map(({ href, label, icon: Icon, active }) => <Link key={href} href={href} aria-current={active ? "page" : undefined}><Icon size={20} aria-hidden="true" /><span>{label}</span></Link>)}
    </nav>
  </>;
}
