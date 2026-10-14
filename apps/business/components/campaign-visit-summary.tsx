import { Send, Users } from "lucide-react";
import styles from "./campaign-visit-summary.module.css";

export type CampaignVisits = { accepted: number; guests: number; visits: number };

export function CampaignVisitSummary({ channel, days, visits, testMode = false }: {
 channel?: string; days: number; visits?: CampaignVisits; testMode?: boolean;
}) {
 const valid = visits && [visits.accepted, visits.guests, visits.visits].every(value => Number.isInteger(value) && value >= 0) && visits.guests <= visits.accepted;
 return <section className={styles.summary} aria-label="Визиты после рассылки">
   <h3>Визиты после рассылки</h3>
   {testMode ? <p>Сейчас настроен Mailpit. Тестовые отправки не подтверждают доставку гостям; результат реальной рассылки здесь не показываем.</p>
     : !valid ? <p>Данные о визитах пока недоступны</p>
     : visits.accepted === 0 ? <p>Нет принятых отправок</p>
     : <>
       <div className={styles.metrics}>
         <div><span><Send size={18} aria-hidden="true" />Принято {channel === "telegram" ? "Telegram" : "SMTP"}</span><strong>{visits.accepted.toLocaleString("ru-RU")}</strong><small>Не подтверждение прочтения</small></div>
         <div><span><Users size={18} aria-hidden="true" />Пришли после отправки</span><strong>{visits.guests.toLocaleString("ru-RU")}</strong><small>Уникальных гостей за {days} дней</small></div>
       </div>
       <p>{visits.visits.toLocaleString("ru-RU")} действительных визитов по компании. Каждый получатель считается один раз; отменённые визиты не учитываются.</p>
       <p>Считаем {days} дней с отправки каждому получателю, по мере появления визитов. Это наблюдение не доказывает, что гости пришли благодаря сообщению.</p>
     </>}
 </section>;
}
