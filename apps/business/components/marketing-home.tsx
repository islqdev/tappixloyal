"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowDownRight, ChartNoAxesCombined, Check, ChevronDown, Coins, CreditCard, Gift, Menu, MessageCircle, Moon, Percent, Play, QrCode, ScanLine, Sun, X } from "lucide-react";
import styles from "./marketing-home.module.css";
import { PilotBudget, ProgramExample } from "./marketing-demos";
import { GuestAccess, IndustryExamples, MarketingBenefits, MarketingGuides } from "./marketing-sections";
import { CashierDemo, ProductHero, ProductShowcase, RegistrationDisplay } from "./marketing-showcase";
import { MarketingLocaleProvider, useMarketingLocale } from "./marketing-locale";
import { CampaignExample, LoyaltyComparison } from "./marketing-story";
import { MarketingFooter, type MarketingSection } from "./marketing-navigation";
import { MarketingSubpage } from "./marketing-subpage";
import { MarketingFaq } from "./marketing-faq";
import { MarketingOverview } from "./marketing-overview";

const salesHref = (message: string) => `https://wa.me/77086288609?text=${encodeURIComponent(message)}`;
const startingMonthlyPrice = 9900;

export function MarketingHome({ section = "home" }: { section?: MarketingSection }) {
  return <MarketingLocaleProvider><MarketingPage section={section} /></MarketingLocaleProvider>;
}

function MarketingPage({ section }: { section: MarketingSection }) {
  const { t, locale, setLocale } = useMarketingLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        entry.target.setAttribute("data-revealed", "true");
        observer.unobserve(entry.target);
      }
    }, { threshold: 0.12 });
    pageRef.current?.querySelectorAll("main > section").forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [section]);

  useEffect(() => {
    try { setDark(localStorage.getItem("tappix-marketing-theme") === "dark"); } catch { /* Theme remains usable without storage. */ }
  }, []);

  useEffect(() => {
    function reveal(hash: string) {
      let id: string;
      try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
      const target = document.getElementById(id);
      if (!target) return;
      let parent = target.closest("details");
      while (parent) { parent.open = true; parent = parent.parentElement?.closest("details") ?? null; }
      return target;
    }
    const onHashChange = () => reveal(window.location.hash)?.scrollIntoView?.();
    const onClick = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
      const hash = anchor?.getAttribute("href");
      if (hash) reveal(hash);
    };
    onHashChange();
    window.addEventListener("hashchange", onHashChange);
    document.addEventListener("click", onClick);
    return () => { window.removeEventListener("hashchange", onHashChange); document.removeEventListener("click", onClick); };
  }, [section]);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    try { localStorage.setItem("tappix-marketing-theme", next ? "dark" : "light"); } catch { /* Keep the in-memory choice. */ }
  }

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setMenuOpen(false); menuRef.current?.focus(); }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [menuOpen]);

  return (
    <div ref={pageRef} className={styles.page} lang={locale} data-marketing-theme={dark ? "dark" : "light"}>
      <a className={styles.skipLink} href="#content">{t("К содержанию")}</a>
      <header className={styles.nav}>
        <Link className={styles.brand} href="/welcome" aria-label={t("Tappix, главная")}>
          <Image src="/tappix-mark.png" alt="" width={32} height={32} />
          <span>Tappix</span>
        </Link>
        <nav id="marketing-navigation" className={`${styles.links} ${menuOpen ? styles.linksOpen : ""}`} aria-label={t("Навигация сайта")}>
          <Link href="/welcome/features" aria-current={section === "features" ? "page" : undefined} onClick={() => setMenuOpen(false)}>{t("Как работает")}</Link>
          <Link href="/demo" onClick={() => setMenuOpen(false)}>{t("Демо")}</Link>
          <Link href="/welcome/pricing" aria-current={section === "pricing" ? "page" : undefined} onClick={() => setMenuOpen(false)}>{t("Стоимость")}</Link>
          <Link href="/login" onClick={() => setMenuOpen(false)}>{t("Войти")}</Link>
          <a className={styles.navCta} aria-label={t("Написать в WhatsApp")} href={salesHref(t("Здравствуйте! Хочу обсудить пилот Tappix."))} target="_blank" rel="noopener noreferrer">WhatsApp<MessageCircle size={17} aria-hidden="true" /></a>
        </nav>
        <button className={styles.themeButton} type="button" onClick={toggleTheme} aria-label={dark ? t("Включить светлую тему") : t("Включить тёмную тему")} title={dark ? t("Светлая тема") : t("Тёмная тема")}>{dark ? <Sun size={21} /> : <Moon size={21} />}</button>
        <div className={styles.languageSwitch} role="group" aria-label="Тіл / Язык">
          <button type="button" lang="ru" aria-pressed={locale === "ru"} onClick={() => setLocale("ru")}>Рус</button>
          <button type="button" lang="kk" aria-pressed={locale === "kk"} onClick={() => setLocale("kk")}>Қаз</button>
        </div>
        <button
          ref={menuRef}
          className={styles.menuButton}
          type="button"
          aria-label={menuOpen ? t("Закрыть меню") : t("Открыть меню")}
          aria-controls="marketing-navigation"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <X size={23} /> : <Menu size={23} />}
        </button>
      </header>

      <main id="content" className={styles.main}>
        {section !== "home" ? <MarketingSubpage section={section} /> : <>
        <div className={styles.heroComposition}>
        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.heroInner}>
            <div className={styles.heroIdentity}>
            <span className={styles.kicker}>{t("ЦИФРОВАЯ ЛОЯЛЬНОСТЬ ДЛЯ БИЗНЕСА")}</span>
            <h1 id="hero-title">Tappix</h1>
            <p className={styles.heroLead}>{t("Любимое место.")}<br />{t("Следующий визит. Ваша награда.")}</p>
            </div>
            <div className={styles.heroInvitation}>
            <p className={styles.heroNote}>{t("Карта в телефоне гостя. Визиты и награды под вашим контролем.")}</p>
            <div className={styles.heroActions}>
              <Link className={styles.primaryButton} href="/demo"><Play size={19} aria-hidden="true" />{t("Попробовать без регистрации")}</Link>
              <a className={styles.textLink} href={salesHref(t("Здравствуйте! Хочу обсудить пилот Tappix."))} target="_blank" rel="noopener noreferrer">{t("Написать в WhatsApp")}<MessageCircle size={19} /></a>
            </div>
            <div className={styles.heroMeta}>
              <span>{locale === "kk" ? <><strong>9 900 ₸</strong>-ден / ай</> : <>От <strong>9 900 ₸</strong> / месяц</>}</span>
              <a href="#product">{t("Посмотреть карту гостя")}<ChevronDown size={16} aria-hidden="true" /></a>
            </div>
            </div>
            <ul className={styles.heroFeatures} aria-label={t("Возможности программы")}>
              <li><a href="#program-visits"><Gift size={18} aria-hidden="true" />{t("Подарки за визиты")}</a></li>
              <li><a href="#program-bonuses"><Coins size={18} aria-hidden="true" />{t("Кешбэк бонусами")}</a></li>
              <li><a href="#program-discount"><Percent size={18} aria-hidden="true" />{t("Скидки гостям")}</a></li>
            </ul>
          </div>
        </section>
        <div className={styles.heroProduct}><ProductHero /></div>
        </div>

        <section className={styles.roles} aria-label={t("Что получает каждый участник")}>
          <div className={styles.container}>
            <a href="#product"><CreditCard aria-hidden="true" /><p><small>01 / {t("Гость")}</small><strong>{t("видит прогресс и награду")}</strong></p><ArrowDownRight aria-hidden="true" /></a>
            <a href="#staff"><ScanLine aria-hidden="true" /><p><small>02 / {t("Сотрудник")}</small><strong>{t("подтверждает визит на кассе")}</strong></p><ArrowDownRight aria-hidden="true" /></a>
            <a href="#owner"><ChartNoAxesCombined aria-hidden="true" /><p><small>03 / {t("Владелец")}</small><strong>{t("следит за возвращениями")}</strong></p><ArrowDownRight aria-hidden="true" /></a>
          </div>
        </section>

        <IndustryExamples />

        <details id="product" className={styles.moreDetails}>
        <summary>{t("Подробнее о карте гостя")}<ChevronDown aria-hidden="true" /></summary>
        <section className={`${styles.section} ${styles.walletSection}`} aria-labelledby="wallet-title">
          <div className={`${styles.container} ${styles.walletGrid}`}>
            <div className={styles.walletCopy}>
              <span className={styles.kicker}>{t("ГЛАЗАМИ КЛИЕНТА")}</span>
              <h2 id="wallet-title">{t("«До подарка ещё два визита»")}</h2>
              <p>{t("Прогресс, награда и карта для кассы находятся на одном экране. Браузер — основной способ пользоваться картой.")}</p>
              <ul className={styles.checkList}>
                <li><Check aria-hidden="true" />{t("Карту можно добавить на главный экран")}</li>
                <li><Check aria-hidden="true" />{t("Telegram подключается только по желанию")}</li>
                <li><Check aria-hidden="true" />{t("Рекламные сообщения — только с согласия")}</li>
              </ul>
            </div>
            <ProductShowcase />
          </div>
        </section>
        </details>

        <section id="staff" className={`${styles.section} ${styles.staffSection}`} aria-labelledby="staff-title">
          <div className={`${styles.container} ${styles.staffGrid}`}>
            <CashierDemo />
            <div className={styles.staffCopy}>
              <span className={styles.kicker}>{t("НА КАССЕ")}</span>
              <h2 id="staff-title">{t("Сотрудник знает, что делать дальше")}</h2>
              <p>{t("Находит карту по QR или короткому коду, видит доступное действие и сохраняет его в истории.")}</p>
              <p className={styles.staffAside}>{t("По одному номеру телефона нельзя открыть чужую карту или перенести бонусы.")}</p>
            </div>
          </div>
        </section>

        <section id="owner" className={`${styles.section} ${styles.ownerSection}`} aria-labelledby="owner-title">
          <div className={styles.container}>
            <div className={styles.ownerHeading}>
              <div><span className={styles.kicker}>{t("ДЛЯ ВЛАДЕЛЬЦА")}</span><h2 id="owner-title">{t("Карты, гости и визиты. Всё перед глазами.")}</h2></div>
              <p>{t("Сколько гостей пришло, сколько вернулось и какие награды выданы. Подробности доступны, когда нужны.")}</p>
            </div>
            <MarketingOverview dark={dark} />
          </div>
          <details className={styles.moreDetails}><summary>{t("Пример результата рассылки")}<ChevronDown aria-hidden="true" /></summary><CampaignExample /></details>
        </section>

        <section id="pricing" className={`${styles.section} ${styles.pricingSection}`} aria-labelledby="pricing-title">
          <div className={styles.container}>
            <div className={styles.offerGrid}>
              <div>
                <span className={styles.kicker}>{t("СТОИМОСТЬ ПОДКЛЮЧЕНИЯ")}</span>
                <h2 id="pricing-title">{t("Начните с одной точки")}</h2>
                <p className={styles.offerPrice}><span>{t("от")}</span><strong>{startingMonthlyPrice.toLocaleString("ru-RU")} ₸</strong><span>{t("/ месяц")}</span></p>
                <p className={styles.offerNote}>{t("Точную стоимость, состав подключения и лимиты согласуем под ваше заведение до запуска.")}</p>
                <a className={styles.primaryButton} href={salesHref(t("Здравствуйте! Хочу обсудить подключение Tappix от 9 900 ₸ в месяц."))} target="_blank" rel="noopener noreferrer" aria-label={t("Обсудить подключение в WhatsApp")}>{t("Обсудить подключение")}<MessageCircle size={19} aria-hidden="true" /></a>
              </div>
              <div className={styles.offerFeatures}>
                <h3>{t("Один понятный путь: от карты до награды")}</h3>
                <ul className={styles.checkList}>
                  <li><Check aria-hidden="true" />{t("Карта с вашим фото, логотипом и правилами")}</li>
                  <li><Check aria-hidden="true" />{t("QR для регистрации гостей")}</li>
                  <li><Check aria-hidden="true" />{t("Сканер и операции сотрудника в браузере")}</li>
                  <li><Check aria-hidden="true" />{t("История визитов и показатели для владельца")}</li>
                </ul>
                <p>{t("Каналы рассылок и дополнительные точки обсуждаются отдельно. Начать можно без покупки NFC-меток.")}</p>
              </div>
            </div>
          </div>
        </section>

        <section id="pilot" className={styles.finalSection} aria-labelledby="final-title">
          <div className={styles.container}>
            <span className={styles.kicker}>{t("ПИЛОТ В ОДНОМ ЗАВЕДЕНИИ")}</span>
            <h2 id="final-title">{t("Проверим программу на реальных визитах")}</h2>
            <p>{t("Вместе выберем награду, подготовим QR и проверим первый визит с сотрудником.")}</p>
            <p className={styles.pilotTerms}>{t("Срок, стоимость и ответственных согласуем и зафиксируем до запуска.")}</p>
            <a className={styles.primaryButton} href={salesHref(t("Здравствуйте! Хочу обсудить пилот Tappix в одном заведении."))} target="_blank" rel="noopener noreferrer">{t("Написать в WhatsApp")}<MessageCircle size={19} /></a>
          </div>
        </section>

        <div className={styles.extraSections}>
          <details className={styles.moreDetails}><summary>{t("Посчитать бюджет")}<ChevronDown aria-hidden="true" /></summary><PilotBudget monthlyPrice={startingMonthlyPrice} /></details>
          <details className={styles.moreDetails}><summary>{t("Подробнее о программе")}<ChevronDown aria-hidden="true" /></summary>
            <section id="how" className={`${styles.section} ${styles.how}`} aria-labelledby="how-title">
              <div className={styles.container}>
                <div className={styles.sectionIntro}><span className={styles.kicker}>{t("ПУТЬ ГОСТЯ")}</span><h2 id="how-title">{t("От первого сканирования до награды")}</h2><p>{t("Без обязательной установки приложения или подключения Telegram.")}</p></div>
                <div className={styles.howGrid}><RegistrationDisplay /><ol className={styles.steps}>
                  <li><span>01</span><div><QrCode aria-hidden="true" /><h3>{t("Сканирует QR или касается NFC")}</h3><p>{t("Открывает страницу заведения на своём телефоне.")}</p></div></li>
                  <li><span>02</span><div><Gift aria-hidden="true" /><h3>{t("Получает карту")}</h3><p>{t("Видит награду и сколько осталось до неё.")}</p></div></li>
                  <li><span>03</span><div><ScanLine aria-hidden="true" /><h3>{t("Показывает QR на кассе")}</h3><p>{t("Сотрудник открывает карту и подтверждает визит. Прогресс обновляется.")}</p></div></li>
                  <li><span>04</span><div><Gift aria-hidden="true" /><h3>{t("Приходит за наградой")}</h3><p>{t("Сотрудник подтверждает выдачу подарка после выполнения условий.")}</p></div></li>
                </ol></div>
              </div>
            </section>
            <ProgramExample /><LoyaltyComparison /><MarketingBenefits /><GuestAccess />
            <section className={`${styles.section} ${styles.mechanicsSection}`} aria-labelledby="mechanics-title"><div className={styles.container}>
              <h2 id="mechanics-title">{t("Программа под ваш бизнес")}</h2>
              <div className={styles.mechanicsGrid}>
                <article id="program-visits"><Gift aria-hidden="true" /><h3>{t("Подарки за визиты")}</h3><p>{t("Награда после заданного числа визитов.")}</p></article>
                <article id="program-bonuses"><Coins aria-hidden="true" /><h3>{t("Кешбэк бонусами")}</h3><p>{t("Начисляйте процент от чека бонусами. Вы задаёте процент, срок действия и лимит оплаты бонусами.")}</p><p>{t("Например: 5% от чека 5 000 ₸ — это 250 бонусов. Не вывод денег на банковскую карту.")}</p></article>
                <article id="program-discount"><Percent aria-hidden="true" /><h3>{t("Скидки гостям")}</h3><p>{t("Фиксированная скидка или рост скидки по мере посещений — по правилам вашей программы.")}</p></article>
              </div>
              <p className={styles.mechanicsNote}>{t("Для базового сценария не нужна интеграция с кассовой системой. Рассылки подключаются отдельно, когда настроен канал доставки и получено согласие клиента.")}</p>
            </div></section>
          </details>
          <details className={styles.moreDetails}><summary>{t("Памятки для запуска")}<ChevronDown aria-hidden="true" /></summary><MarketingGuides /></details>
        </div>

        <MarketingFaq compact />

        </>}
      </main>

      <MarketingFooter section={section} />
    </div>
  );
}
