"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Check, ChevronDown, Gift, Menu, MessageCircle, QrCode, ScanLine, X } from "lucide-react";
import { API_URL } from "@/lib/api";
import { fallbackPlans, planPresentation, type PlanDefinition } from "@/lib/plans";
import styles from "./marketing-home.module.css";

const salesHref = (message: string) => `https://wa.me/77086288609?text=${encodeURIComponent(message)}`;

export function MarketingHome() {
  const [annual, setAnnual] = useState(false);
  const [plans, setPlans] = useState<PlanDefinition[]>(fallbackPlans);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/public/plans`)
      .then((response) => response.json())
      .then((result) => {
        if (result.success && Array.isArray(result.data)) setPlans(result.data);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [menuOpen]);

  return (
    <div className={styles.page}>
      <a className={styles.skipLink} href="#content">К содержанию</a>
      <header className={styles.nav}>
        <Link className={styles.brand} href="/welcome" aria-label="Tappix, главная">
          <Image src="/tappix-mark.png" alt="" width={32} height={32} />
          <span>Tappix</span>
        </Link>
        <button
          className={styles.menuButton}
          type="button"
          aria-label={menuOpen ? "Закрыть меню" : "Открыть меню"}
          aria-controls="marketing-navigation"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <X size={23} /> : <Menu size={23} />}
        </button>
        <nav id="marketing-navigation" className={`${styles.links} ${menuOpen ? styles.linksOpen : ""}`} aria-label="Навигация сайта">
          <a href="#how" onClick={() => setMenuOpen(false)}>Как работает</a>
          <a href="#product" onClick={() => setMenuOpen(false)}>Продукт</a>
          <a href="#pricing" onClick={() => setMenuOpen(false)}>Тарифы</a>
          <Link href="/login" onClick={() => setMenuOpen(false)}>Войти</Link>
          <a className={styles.navCta} href={salesHref("Здравствуйте! Хочу обсудить пилот Tappix.")} target="_blank" rel="noopener noreferrer">Написать в WhatsApp <MessageCircle size={17} /></a>
        </nav>
      </header>

      <main id="content" className={styles.main}>
        <section className={styles.hero} aria-labelledby="hero-title">
          <Image className={styles.heroImage} src="/marketing/cafe-checkout.jpg" alt="" fill priority sizes="100vw" />
          <div className={styles.heroVeil} />
          <div className={styles.heroInner}>
            <span className={styles.kicker}>ЦИФРОВАЯ ЛОЯЛЬНОСТЬ ДЛЯ БИЗНЕСА</span>
            <h1 id="hero-title">Tappix</h1>
            <p className={styles.heroLead}>Карта, которая показывает гостю путь до награды, а вам — что происходит после первого визита.</p>
            <div className={styles.heroActions}>
              <a className={styles.primaryButton} href={salesHref("Здравствуйте! Хочу обсудить пилот Tappix.")} target="_blank" rel="noopener noreferrer">Написать в WhatsApp <MessageCircle size={19} /></a>
              <a className={styles.textLink} href="#how">Посмотреть, как работает <ChevronDown size={19} /></a>
            </div>
            <p className={styles.heroNote}>Начать можно с одной точки и одной понятной награды.</p>
          </div>
        </section>

        <section className={styles.roles} aria-label="Что получает каждый участник">
          <div className={styles.container}>
            <p><strong>Гость</strong><span>видит прогресс и награду</span></p>
            <p><strong>Сотрудник</strong><span>подтверждает визит на кассе</span></p>
            <p><strong>Владелец</strong><span>следит за возвращениями</span></p>
          </div>
        </section>

        <section id="how" className={`${styles.section} ${styles.how}`} aria-labelledby="how-title">
          <div className={styles.container}>
            <div className={styles.sectionIntro}>
              <span className={styles.kicker}>ПУТЬ ГОСТЯ</span>
              <h2 id="how-title">Один QR. Личная карта. Понятный следующий визит.</h2>
              <p>Гостю не нужно устанавливать приложение или подключать Telegram, чтобы получить карту.</p>
            </div>
            <div className={styles.howGrid}>
              <div className={styles.scenePhoto}>
                <Image src="/marketing/qr-reception.jpg" alt="Гость сканирует QR у стойки" fill sizes="(max-width: 800px) 100vw, 55vw" />
              </div>
              <ol className={styles.steps}>
                <li><span>01</span><div><QrCode aria-hidden="true" /><h3>Сканирует QR или NFC</h3><p>Открывает страницу заведения на своём телефоне.</p></div></li>
                <li><span>02</span><div><Gift aria-hidden="true" /><h3>Получает карту</h3><p>Видит награду и сколько осталось до неё.</p></div></li>
                <li><span>03</span><div><ScanLine aria-hidden="true" /><h3>Возвращается с картой</h3><p>Показывает её сотруднику, который фиксирует операцию.</p></div></li>
              </ol>
            </div>
          </div>
        </section>

        <section id="product" className={`${styles.section} ${styles.walletSection}`} aria-labelledby="wallet-title">
          <div className={`${styles.container} ${styles.walletGrid}`}>
            <div className={styles.walletCopy}>
              <span className={styles.kicker}>ГЛАЗАМИ КЛИЕНТА</span>
              <h2 id="wallet-title">«До подарка ещё два визита»</h2>
              <p>Прогресс, награда и карта для кассы находятся на одном экране. Браузер — основной способ пользоваться картой.</p>
              <ul className={styles.checkList}>
                <li><Check aria-hidden="true" />Карту можно добавить на главный экран</li>
                <li><Check aria-hidden="true" />Telegram подключается только по желанию</li>
                <li><Check aria-hidden="true" />Рекламные сообщения — только с согласия</li>
              </ul>
            </div>
            <figure className={styles.walletFigure}>
              <Image src="/marketing/wallet-demo.png" alt="Демонстрационная карта: четыре из шести посещений, до подарка осталось два" width={430} height={900} sizes="(max-width: 800px) 80vw, 360px" />
              <figcaption>Экран Tappix. Данные вымышленные.</figcaption>
            </figure>
          </div>
        </section>

        <section className={`${styles.section} ${styles.staffSection}`} aria-labelledby="staff-title">
          <div className={`${styles.container} ${styles.staffGrid}`}>
            <div className={styles.staffPhoto}>
              <Image src="/marketing/staff-counter.jpg" alt="Сотрудник обслуживает гостя у кассы" fill sizes="(max-width: 800px) 100vw, 50vw" />
            </div>
            <div className={styles.staffCopy}>
              <span className={styles.kicker}>НА КАССЕ</span>
              <h2 id="staff-title">Сотрудник знает, что делать дальше</h2>
              <p>Находит карту по QR или короткому коду, видит доступное действие и сохраняет его в истории.</p>
              <p className={styles.staffAside}>По одному номеру телефона нельзя открыть чужую карту или перенести бонусы.</p>
            </div>
          </div>
        </section>

        <section className={`${styles.section} ${styles.ownerSection}`} aria-labelledby="owner-title">
          <div className={styles.container}>
            <div className={styles.ownerHeading}>
              <div><span className={styles.kicker}>ПАНЕЛЬ ВЛАДЕЛЬЦА</span><h2 id="owner-title">Видно, возвращаются ли гости</h2></div>
              <p>Посещения, новые клиенты, повторные визиты и награды — в обзоре по выбранному периоду и филиалу.</p>
            </div>
            <a className={styles.overviewImage} href="/marketing/overview-demo.png" target="_blank" rel="noopener noreferrer" aria-label="Открыть пример экрана Обзор в новой вкладке">
              <Image src="/marketing/overview-demo.png" alt="Демонстрационный экран Обзор Tappix с показателями и графиком посещений" width={1440} height={1000} sizes="(max-width: 800px) 100vw, 1120px" />
            </a>
            <p className={styles.demoNote}>Интерфейс продукта, показатели демонстрационные. Нажмите на изображение, чтобы рассмотреть его целиком.</p>
          </div>
        </section>

        <section className={`${styles.section} ${styles.mechanicsSection}`} aria-labelledby="mechanics-title">
          <div className={styles.container}>
            <span className={styles.kicker}>ВАШИ ПРАВИЛА</span>
            <h2 id="mechanics-title">Программа под ваш бизнес</h2>
            <div className={styles.mechanicsGrid}>
              <article><span>01</span><h3>Посещения</h3><p>Награда после заданного числа визитов.</p></article>
              <article><span>02</span><h3>Бонусы</h3><p>Баланс меняется после подтверждённых операций.</p></article>
              <article><span>03</span><h3>Растущая скидка</h3><p>Условия зависят от прогресса по программе.</p></article>
            </div>
            <p className={styles.mechanicsNote}>Для базового сценария не нужна интеграция с кассовой системой. Рассылки подключаются отдельно, когда настроен канал доставки и получено согласие клиента.</p>
          </div>
        </section>

        <section id="pricing" className={`${styles.section} ${styles.pricingSection}`} aria-labelledby="pricing-title">
          <div className={styles.container}>
            <div className={styles.pricingHeading}>
              <div><span className={styles.kicker}>ТАРИФЫ</span><h2 id="pricing-title">Начните с одной точки</h2><p>Выберите подходящий масштаб. Детали подключения обсудим до запуска.</p></div>
              <div className={styles.billingSwitch} role="group" aria-label="Период оплаты">
                <button type="button" aria-pressed={!annual} className={!annual ? styles.billingActive : ""} onClick={() => setAnnual(false)}>Месяц</button>
                <button type="button" aria-pressed={annual} className={annual ? styles.billingActive : ""} onClick={() => setAnnual(true)}>Год</button>
              </div>
            </div>
            <div className={styles.planGrid}>
              {plans.map((plan) => {
                const info = planPresentation[plan.id];
                return <article className={`${styles.plan} ${plan.highlighted ? styles.featuredPlan : ""}`} key={plan.id}>
                  <div><span className={styles.planName}>{plan.name}</span><h3>{plan.description}</h3><p className={styles.planLocation}>{info.locations}</p></div>
                  <p className={styles.planPrice}><strong>{(annual ? plan.annualPrice : plan.monthlyPrice).toLocaleString("ru-RU")} ₸</strong><span> / {annual ? "год" : "месяц"}</span></p>
                  <ul>{info.features.map((feature) => <li key={feature}><Check aria-hidden="true" />{feature}</li>)}</ul>
                  <a href={salesHref(`Здравствуйте! Хочу обсудить тариф ${plan.name} в Tappix.`)} target="_blank" rel="noopener noreferrer" aria-label={`Обсудить тариф ${plan.name} в WhatsApp`}>Обсудить {plan.name} <MessageCircle size={18} /></a>
                </article>;
              })}
            </div>
            <p className={styles.pricingNote}>Нужны индивидуальные лимиты? <a href={salesHref("Здравствуйте! Хочу обсудить индивидуальные условия Tappix.")} target="_blank" rel="noopener noreferrer">Написать в WhatsApp</a>. Стоимость и состав уточняются перед подключением.</p>
          </div>
        </section>

        <section className={`${styles.section} ${styles.faqSection}`} aria-labelledby="faq-title">
          <div className={styles.container}>
            <span className={styles.kicker}>ЧАСТЫЕ ВОПРОСЫ</span>
            <h2 id="faq-title">Перед первым запуском</h2>
            <div className={styles.faqList}>
              <details><summary>Клиенту нужен Telegram?<ChevronDown aria-hidden="true" /></summary><p>Нет. Карта открывается в браузере телефона. Telegram можно подключить позже как дополнительный способ доступа.</p></details>
              <details><summary>Нужна интеграция с кассой?<ChevronDown aria-hidden="true" /></summary><p>Для базовой программы — нет. Сотрудник подтверждает визиты и награды в Tappix; интеграции обсуждаются отдельно.</p></details>
              <details><summary>Как сотрудник отмечает визит?<ChevronDown aria-hidden="true" /></summary><p>Находит карту по QR или короткому коду, выбирает доступное действие и сохраняет операцию в истории.</p></details>
              <details><summary>Что видит владелец?<ChevronDown aria-hidden="true" /></summary><p>Посещения, новых и вернувшихся клиентов, награды и динамику по периоду и филиалу.</p></details>
            </div>
          </div>
        </section>

        <section className={styles.finalSection} aria-labelledby="final-title">
          <div className={styles.container}>
            <span className={styles.kicker}>ПИЛОТ В ОДНОМ ЗАВЕДЕНИИ</span>
            <h2 id="final-title">Проверим программу на реальных визитах</h2>
            <p>Начнём с одной механики лояльности и одной точки, чтобы проверить весь путь без сложного внедрения.</p>
            <div className={styles.pilotSteps}>
              <div><strong>01 · Настройка</strong><span>Вместе выбираем награду, создаём QR и проверяем тестовую карту.</span></div>
              <div><strong>02 · Работа</strong><span>Сотрудник подтверждает визиты; гость видит обновлённый прогресс.</span></div>
              <div><strong>03 · Итог</strong><span>Смотрим регистрации, подтверждённые операции и первые повторные визиты.</span></div>
            </div>
            <p className={styles.pilotTerms}>Срок, стоимость и ответственных согласуем и зафиксируем до запуска.</p>
            <a className={styles.primaryButton} href={salesHref("Здравствуйте! Хочу обсудить пилот Tappix в одном заведении.")} target="_blank" rel="noopener noreferrer">Написать в WhatsApp <MessageCircle size={19} /></a>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={styles.container}>
          <Link className={styles.brand} href="/welcome"><Image src="/tappix-mark.png" alt="" width={27} height={27} /><span>Tappix</span></Link>
          <p>Цифровая карта и программа лояльности для бизнеса.</p>
          <div><a href={salesHref("Здравствуйте! Хочу узнать о Tappix.")} target="_blank" rel="noopener noreferrer">WhatsApp: +7 708 628 86 09</a><a href="mailto:hello@tappix.kz">hello@tappix.kz</a><Link href="/login">Вход для бизнеса</Link></div>
        </div>
      </footer>
    </div>
  );
}
