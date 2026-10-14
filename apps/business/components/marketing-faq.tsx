"use client";
import Link from "next/link";
import { ArrowUpRight, ChevronDown, Gift, MessageCircle, QrCode, ScanLine } from "lucide-react";
import { useMarketingLocale } from "./marketing-locale";
import styles from "./marketing-home.module.css";

const questions = [
  ["Клиенту нужен Telegram?", "Нет. Карта открывается в браузере телефона. Telegram можно подключить позже как дополнительный способ доступа."],
  ["Нужна интеграция с кассой?", "Для базовой программы — нет. Сотрудник подтверждает визиты и награды в Tappix; интеграции обсуждаются отдельно."],
  ["Что будет при смене телефона?", "Доступ можно восстановить через заранее подключённый Telegram или подтверждённый email, если доставка настроена. Без них нужна проверка владельца через заведение; одного номера телефона недостаточно."],
  ["Как сотрудник отмечает визит?", "Находит карту по QR или короткому коду, выбирает доступное действие и сохраняет операцию в истории."],
  ["Что видит владелец?", "Посещения, новых и вернувшихся клиентов, награды и динамику по периоду и филиалу."],
  ["Сколько стоит подключение?", "От 9 900 ₸ в месяц. Точную стоимость, число точек, лимиты и условия пилота согласуем до запуска."],
  ["Обязательно покупать NFC-метки?", "Нет. Начать можно с напечатанного QR и устройства сотрудника с браузером и интернетом. NFC-метка — дополнительный способ открыть ту же страницу регистрации."],
  ["Можно работать без интернета?", "Для регистрации, актуального баланса и подтверждения операций нужен интернет. Офлайн-начисления не обещаем."],
  ["Рассылки входят в запуск автоматически?", "Нет. Сначала настраивается канал доставки и проверяется согласие получателя. WhatsApp на этом сайте предназначен для обсуждения подключения с командой Tappix, а не для автоматических рассылок гостям."],
  ["Как проходит пилот?", "Согласуем условия, настроим одну программу в одной точке и проверим путь гостя с сотрудником. По итогам посмотрим операции, повторные визиты и затраты на награды. Срок и стоимость фиксируются до старта."],
] as const;

export function MarketingFaq({ compact = false }: { compact?: boolean }) {
  const { t } = useMarketingLocale();
  return <section id="faq" className={`${styles.section} ${styles.faqSection}`} aria-labelledby="faq-title">
    <div className={`${styles.container} ${compact ? styles.faqGrid : ""}`}>
      <div className={styles.faqIntro}>
        <span className={styles.kicker}>{t("ЧАСТЫЕ ВОПРОСЫ")}</span>
        <h2 id="faq-title">{t(compact ? "Остались вопросы?" : "Вопросы и ответы")}</h2>
        {compact && <>
          <div className={styles.miniJourney} aria-hidden="true"><QrCode /><i /><ScanLine /><i /><Gift /></div>
          <a className={styles.textLink} href="https://wa.me/77086288609" target="_blank" rel="noopener noreferrer"><MessageCircle size={19} aria-hidden="true" />{t("Поможем с первым запуском")}</a>
        </>}
      </div>
      <div>
        <div className={styles.faqList}>
          {(compact ? questions.slice(0, 3) : questions).map(([question, answer]) => <details key={question}>
            <summary>{t(question)}<ChevronDown aria-hidden="true" /></summary><p>{t(answer)}</p>
          </details>)}
        </div>
        {compact && <Link className={styles.inlineLink} href="/welcome/help#faq">{t("Все вопросы и ответы")}<ArrowUpRight size={18} aria-hidden="true" /></Link>}
      </div>
    </div>
  </section>;
}
