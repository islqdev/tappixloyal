"use client";

import { useMarketingLocale } from "./marketing-locale";

import { useState } from "react";
import { ArrowRight, Check, MessageCircle, Send, Users } from "lucide-react";
import page from "./marketing-home.module.css";
import styles from "./marketing-story.module.css";

export function LoyaltyComparison() {
  const { t } = useMarketingLocale();
  const rows = [
    [t("Карточка в кошельке"), t("Прогресс приходится хранить на бумаге."), t("Карта в телефоне"), t("Гость видит свои визиты и ближайшую награду в браузере.")],
    [t("Отметки вручную"), t("Сложно собрать историю и проверить операции."), t("Понятная работа на кассе"), t("Сотрудник находит карту и подтверждает действие. Операция остаётся в истории.")],
    [t("Результат на ощущениях"), t("Не всегда понятно, кто вернулся и что изменилось."), t("Визиты в цифрах"), t("Владелец видит посещения, возвращения и выданные награды за выбранный период.")],
  ];
  return <section className={`${page.section} ${styles.comparison}`} aria-labelledby="comparison-title">
    <div className={page.container}>
      <div className={page.sectionIntro}><span className={page.kicker}>{t("ЗАЧЕМ Tappix")}</span><h2 id="comparison-title">{t("Меньше ручной работы. Больше ясности.")}</h2><p>{t("Не нужно создавать своё приложение. Начните с карты, понятной награды и истории визитов.")}</p></div>
      <div className={styles.compareLabels} aria-hidden="true"><span>{t("Без общей системы")}</span><span>{t("С Tappix")}</span></div>
      {rows.map(([before, problem, after, benefit]) => <div className={styles.compareRow} key={before}>
        <div><h3>{before}</h3><p>{problem}</p></div>
        <div><Check size={20} aria-hidden="true" /><h3>{after}</h3><p>{benefit}</p></div>
      </div>)}
    </div>
  </section>;
}

export function CampaignExample() {
  const { t, locale } = useMarketingLocale();
  const [days, setDays] = useState(7);
  const guests = days === 7 ? 19 : 27;
  return <section className={`${page.section} ${styles.campaignSection}`} aria-labelledby="campaign-example-title">
    <div className={page.container}>
      <div className={page.sectionIntro}><span className={page.kicker}>{t("РЕЗУЛЬТАТ РАССЫЛКИ")}</span><h2 id="campaign-example-title">{t("Сообщение отправлено. А гости пришли?")}</h2><p>{t("Не только счётчик отправок. Смотрите, сколько получателей затем посетили заведение.")}</p></div>
      <div className={styles.campaignLayout}>
        <div className={styles.message}>
          <div className={styles.messageHeading}><MessageCircle aria-hidden="true" /><span>{t("Кофейня Лист")}<small>{t("Пример сообщения гостям")}</small></span></div>
          <h3>{t("Знакомьтесь: новый фисташковый латте")}</h3>
          <p>{t("Добавили в меню новый напиток. Заглядывайте попробовать, будем рады вас видеть!")}</p>
          <span className={styles.messageFoot}><Send size={16} aria-hidden="true" />{t("Только гостям, согласившимся на рассылки")}</span>
        </div>
        <div className={styles.result}>
          <div className={styles.resultHeading}><span>{t("Демонстрационные данные")}</span><div className={styles.period} aria-label={t("Период примера рассылки")}>{[7,14].map(value => <button key={value} type="button" aria-pressed={days === value} onClick={() => setDays(value)}>{value} {t("дней")}</button>)}</div></div>
          <div className={styles.resultMetrics} aria-live="polite"><div><strong>128</strong><span>{t("Принято каналом")}</span></div><ArrowRight aria-hidden="true" /><div><strong>{guests}</strong><span>{locale === "kk" ? `${days} күнде келген қонақтар` : `Гостей пришли за ${days} дней`}</span></div></div>
          <p className={styles.resultDetail}><Users size={19} aria-hidden="true" />{t("Один гость считается один раз, даже если пришёл несколько раз.")}</p>
          <p className={styles.disclaimer}>{t("Визит после отправки не доказывает, что причиной было сообщение. Открытия не показываем без подтверждённых данных канала.")}</p>
        </div>
      </div>
    </div>
  </section>;
}
