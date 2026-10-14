"use client";

import Link from "next/link";
import { ArrowLeft, Check, Coins, Gift, Percent, MessageCircle } from "lucide-react";
import { MarketingFaq } from "./marketing-faq";
import { useMarketingLocale } from "./marketing-locale";
import { MarketingBenefits, MarketingGuides, GuestAccess } from "./marketing-sections";
import { PilotBudget, ProgramExample } from "./marketing-demos";
import { ProductShowcase, CashierDemo } from "./marketing-showcase";
import { CampaignExample } from "./marketing-story";
import type { MarketingSection } from "./marketing-navigation";
import styles from "./marketing-home.module.css";
import detail from "./marketing-subpage.module.css";

export function MarketingSubpage({ section }: { section: Exclude<MarketingSection, "home"> }) {
  const { t } = useMarketingLocale();
  const titles = { features: t("Возможности Tappix"), pricing: t("Стоимость и запуск"), guests: t("Ваша карта. Всегда под рукой."), help: t("Помощь и поддержка") };
  const descriptions = {
    features: t("Карта гостя, работа сотрудника и результат для владельца. Выберите программу под своё заведение."),
    pricing: t("Начните с одной точки. Условия и объём подключения согласуем до запуска."),
    guests: t("Собирайте визиты, следите за бонусами и показывайте карту на кассе."),
    help: t("Ответы для владельцев и гостей. Если вопрос остался, напишите команде Tappix."),
  };
  const sales = `https://wa.me/77086288609?text=${encodeURIComponent(t("Здравствуйте! Хочу обсудить пилот Tappix."))}`;
  return <>
    <header className={detail.intro}>
      <Link href="/welcome"><ArrowLeft size={16} aria-hidden="true" />{t("На главную")}</Link>
      <h1>{titles[section]}</h1><p>{descriptions[section]}</p>
    </header>
    {section === "features" && <>
      <section className={`${styles.section} ${styles.mechanicsSection}`}><div className={styles.container}>
        <h2>{t("Программа под ваш бизнес")}</h2>
        <div className={styles.mechanicsGrid}>
          <article><Gift aria-hidden="true" /><h3>{t("Подарки за визиты")}</h3><p>{t("Награда после заданного числа визитов.")}</p></article>
          <article><Coins aria-hidden="true" /><h3>{t("Кешбэк бонусами")}</h3><p>{t("Начисляйте процент от чека бонусами. Вы задаёте процент, срок действия и лимит оплаты бонусами.")}</p><p>{t("Например: 5% от чека 5 000 ₸ — это 250 бонусов. Не вывод денег на банковскую карту.")}</p></article>
          <article><Percent aria-hidden="true" /><h3>{t("Скидки гостям")}</h3><p>{t("Фиксированная скидка или рост скидки по мере посещений — по правилам вашей программы.")}</p></article>
        </div>
      </div></section>
      <ProgramExample />
      <MarketingBenefits />
      <section className={styles.section}><div className={`${styles.container} ${styles.staffGrid}`}><CashierDemo /><div className={styles.staffCopy}><h2>{t("Сотрудник знает, что делать дальше")}</h2><p>{t("Находит карту по QR или короткому коду, видит доступное действие и сохраняет его в истории.")}</p><Link className={styles.textLink} href="/demo">{t("Попробовать без регистрации")}</Link></div></div></section>
      <CampaignExample />
    </>}
    {section === "pricing" && <>
      <section className={`${styles.section} ${styles.pricingSection}`}><div className={`${styles.container} ${styles.offerGrid}`}>
        <div><h2>{t("Начните с одной точки")}</h2><p className={styles.offerPrice}><span>{t("от")}</span><strong>9 900 ₸</strong><span>{t("/ месяц")}</span></p><p className={styles.offerNote}>{t("Точную стоимость, состав подключения и лимиты согласуем под ваше заведение до запуска.")}</p><a className={styles.primaryButton} href={sales} target="_blank" rel="noopener noreferrer">{t("Обсудить подключение")}<MessageCircle size={18} aria-hidden="true" /></a></div>
        <div className={styles.offerFeatures}><h3>{t("Один понятный путь: от карты до награды")}</h3><ul className={styles.checkList}>
          <li><Check aria-hidden="true" />{t("Карта с вашим фото, логотипом и правилами")}</li>
          <li><Check aria-hidden="true" />{t("QR для регистрации гостей")}</li>
          <li><Check aria-hidden="true" />{t("Сканер и операции сотрудника в браузере")}</li>
          <li><Check aria-hidden="true" />{t("История визитов и показатели для владельца")}</li>
        </ul><p>{t("Каналы рассылок и дополнительные точки обсуждаются отдельно. Начать можно без покупки NFC-меток.")}</p></div>
      </div></section>
      <PilotBudget monthlyPrice={9900} />
    </>}
    {section === "guests" && <>
      <section className={styles.section}><div className={`${styles.container} ${styles.walletGrid}`}><div className={styles.walletCopy}><h2>{t("«До подарка ещё два визита»")}</h2><p>{t("Прогресс, награда и карта для кассы находятся на одном экране. Браузер — основной способ пользоваться картой.")}</p><ul className={styles.checkList}><li><Check aria-hidden="true" />{t("Карту можно добавить на главный экран")}</li><li><Check aria-hidden="true" />{t("Telegram подключается только по желанию")}</li><li><Check aria-hidden="true" />{t("Рекламные сообщения — только с согласия")}</li></ul><Link href="/demo" className={styles.textLink}>{t("Попробовать без регистрации")}</Link></div><ProductShowcase /></div></section>
      <GuestAccess />
    </>}
    {section === "help" && <>
      <MarketingFaq />
      <MarketingGuides />
    </>}
    <section id="pilot" className={detail.contact}><div><h2>{t("Обсудить пилот")}</h2><p>{t("Срок, стоимость и ответственных согласуем и зафиксируем до запуска.")}</p></div><a className={styles.primaryButton} href={sales} target="_blank" rel="noopener noreferrer">{t("Написать в WhatsApp")}<MessageCircle size={18} aria-hidden="true" /></a></section>
  </>;
}
