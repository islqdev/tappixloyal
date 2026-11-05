"use client";

import { useState } from "react";
import { ArrowLeft, RefreshCw, Settings } from "lucide-react";
import {
  PlatformActivity,
  usePlatformData,
  type PlatformMode,
} from "./platform-activity";
import type { PlatformRequest } from "./platform-attention";
import { accountStatusLabel, companyStatusLabel } from "@/lib/labels";
import styles from "./platform-company-workspace.module.css";

type Overview = {
  company: {
    id: string;
    name: string;
    slug: string;
    status: string;
    createdAt: string;
  };
  owners: {
    id: string;
    name: string;
    email: string;
    phone?: string;
    status: string;
  }[];
  subscription: {
    planCode: string;
    status: string;
    amount: number;
    currency: string;
    billingPeriod: string;
    currentPeriodEndsAt?: string;
  } | null;
  setup: { programConfigured: boolean; hasVisit: boolean };
  metrics: { guests: number; staff: number; branches: number; visitsToday: number };
  capacity: {
    code: "customers" | "staff" | "branches" | "smart_links" | "messages_monthly";
    enabled: boolean;
    limit: number | null;
    used: number;
    remaining: number | null;
    state: "available" | "exhausted" | "disabled" | "unlimited";
    source: "plan" | "override";
    overrideEndsAt: string | null;
  }[];
  recentVisits: {
    id: string;
    customerName?: string;
    branch?: string;
    createdAt: string;
    points: number;
  }[];
  supportRequests: {
    id: string;
    subject: string;
    message: string;
    status: string;
    createdAt: string;
  }[];
  audit: {
    id: string;
    actorName?: string;
    action: string;
    reason?: string;
    createdAt: string;
  }[];
  campaigns: {
    id: string;
    name: string;
    channel: string;
    status: string;
    recipients: number;
    sentRecipients: number;
    failedRecipients: number;
    uniqueVisitors: number;
    visits: number;
    sentAt?: string;
    windowDays: number;
  }[];
  emailTransport?: string;
  asOf: string;
};
const date = (value?: string) =>
  value
    ? new Date(value).toLocaleString("ru-RU", {
        timeZone: "Asia/Almaty",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Не указан";
const labels: Record<string, string> = {
  active: "Активна",
  trial: "Пробный период",
  past_due: "Просрочена",
  canceled: "Отменена",
  cancelled: "Отменена",
  expired: "Истекла",
  new: "Новое",
  open: "Открыто",
  in_progress: "В работе",
  resolved: "Решено",
  closed: "Закрыто",
  draft: "Черновик",
  scheduled: "Запланирована",
  sending: "Отправляется",
  sent: "Отправлена",
  failed: "Ошибка",
  paused: "Приостановлена",
  monthly: "месяц",
  yearly: "год",
};
const actions: Record<string, string> = {
  "platform.subscription.updated": "Изменена подписка",
  "loyalty.manual_bonus": "Скорректированы бонусы",
  "loyalty.approval.requested": "Запрошено подтверждение бонусов",
  "loyalty.approval.approved": "Бонусная операция одобрена",
  "loyalty.approval.rejected": "Бонусная операция отклонена",
  "company.status.changed": "Изменён статус компании",
  "company.subscription.changed": "Изменена подписка",
  "platform.company.status_changed": "Изменён статус компании",
  "platform.company.subscription_changed": "Изменена подписка",
  "customer.bonus.adjusted": "Скорректированы бонусы",
  "platform.company.provisioned": "Создана компания",
  "loyalty.program.published": "Настроена программа",
  "support.session.started": "Открыт доступ поддержки",
};
const capacityLabels: Record<Overview["capacity"][number]["code"], string> = {
  customers: "Гости",
  staff: "Сотрудники",
  branches: "Филиалы",
  smart_links: "QR/NFC-точки",
  messages_monthly: "Уведомления за месяц",
};

export function PlatformCompanyWorkspace({
  companyId,
  request,
  onBack,
  onManage,
  version,
}: {
  companyId: string;
  request: PlatformRequest;
  onBack: () => void;
  onManage: () => void;
  version: number;
}) {
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<"summary" | PlatformMode>("summary");
  const { data, failed } = usePlatformData<Overview>(
    `/admin/companies/${encodeURIComponent(companyId)}/overview`,
    request,
    revision + version,
  );
  return (
    <div className={styles.workspace}>
      <div className={styles.heading}>
        <button onClick={onBack}>
          <ArrowLeft size={18} />К списку
        </button>
        <button onClick={onManage}>
          <Settings size={18} />
          Управлять компанией
        </button>
      </div>
      {failed ? (
        <div role="alert">
          <p>Не удалось загрузить карточку компании.</p>
          <button onClick={() => setRevision((value) => value + 1)}>
            Повторить
          </button>
        </div>
      ) : !data ? (
        <div className={styles.skeleton} role="status" aria-label="Загружаем карточку компании" aria-busy="true">
          <span /><span /><span />
        </div>
      ) : (
        <>
          <div className={styles.heading}>
            <div>
              <h2>{data.company.name}</h2>
              <p>
                {companyStatusLabel(data.company.status)} · {data.company.slug}
              </p>
              <small>
                Создана {date(data.company.createdAt)} · Время Алматы
              </small>
            </div>
            <button
              aria-label="Обновить карточку компании"
              title="Обновить карточку компании"
              onClick={() => setRevision((value) => value + 1)}
            >
              <RefreshCw size={18} />
            </button>
          </div>
          <nav className={styles.tabs} aria-label="Разделы компании">
            {(
              [
                ["summary", "Сводка"],
                ["activity", "Аналитика"],
                ["guests", "Гости"],
                ["staff", "Сотрудники"],
                ["visits", "Посещения"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                aria-current={mode === value ? "page" : undefined}
                onClick={() => setMode(value)}
              >
                {label}
              </button>
            ))}
          </nav>
          {mode !== "summary" ? (
            <PlatformActivity
              embedded
              companies={[data.company]}
              companyId={companyId}
              onCompany={() => {}}
              mode={mode}
              onMode={setMode}
              request={request}
              onManage={onManage}
              version={version + revision}
            />
          ) : (
            <>
              <div className={styles.metrics}>
                <div>
                  <strong>{data.metrics.visitsToday}</strong>
                  <span>Посещений сегодня</span>
                </div>
                <div>
                  <strong>{data.metrics.guests}</strong>
                  <span>Гостевых карт</span>
                </div>
                <div>
                  <strong>{data.metrics.staff}</strong>
                  <span>Доступов сотрудников</span>
                </div>
                <div>
                  <strong>{data.metrics.branches}</strong>
                  <span>{data.metrics.branches === 1 ? "филиал" : "филиала"}</span>
                </div>
              </div>
              <div className={styles.columns}>
                <section>
                  <h3>Владельцы и контакты</h3>
                  {!data.owners.length ? (
                    <p>Владелец не указан.</p>
                  ) : (
                    <ul className={styles.rows}>
                      {data.owners.map((owner) => (
                        <li key={owner.id}>
                          <strong>{owner.name}</strong>
                          <small>{accountStatusLabel(owner.status)}</small>
                          <a href={`mailto:${owner.email}`}>{owner.email}</a>
                          {owner.phone && (
                            <p>
                              <a
                                href={`tel:${owner.phone.replace(/[^+\d]/g, "")}`}
                              >
                                {owner.phone}
                              </a>
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section>
                  <h3>Подписка и запуск</h3>
                  {data.subscription ? (
                    <>
                      <p>
                        <strong>{data.subscription.planCode}</strong> ·{" "}
                        {labels[data.subscription.status] ||
                          data.subscription.status}
                      </p>
                      <p>
                        {data.subscription.amount.toLocaleString("ru-RU")}{" "}
                        {data.subscription.currency} /{" "}
                        {labels[data.subscription.billingPeriod] ||
                          data.subscription.billingPeriod}
                      </p>
                      <p>Срок: {date(data.subscription.currentPeriodEndsAt)}</p>
                    </>
                  ) : (
                    <p>Подписка не подключена.</p>
                  )}
                  <ul className={styles.rows}>
                    <li>
                      {data.setup.programConfigured
                        ? "Программа настроена"
                        : "Нужно настроить программу"}
                    </li>
                    <li>
                      {data.setup.hasVisit
                        ? "Первое посещение состоялось"
                        : "Первого посещения ещё нет"}
                    </li>
                  </ul>
                  {data.recentVisits[0] && <p>Последний визит: {date(data.recentVisits[0].createdAt)}</p>}
                  {data.company.status === "blocked" && (() => {
                    const reason = data.audit.find(item => item.reason && (item.action.includes("status") || item.action.includes("blocked")))?.reason;
                    return <p className={styles.blockReason}>Причина блокировки: {reason || "Не указана"}</p>;
                  })()}
                </section>
                <section aria-label="Тариф и лимиты компании" className={styles.capacity}>
                  <h3>Тариф и лимиты</h3>
                  {!data.capacity.length ? <p>Лимиты не настроены.</p> : <ul className={styles.rows}>
                    {data.capacity.map(item => <li key={item.code}>
                      <strong>{capacityLabels[item.code]}</strong>
                      <span>{item.used.toLocaleString("ru-RU")} из {item.limit === null ? (item.enabled ? "без лимита" : "0") : item.limit.toLocaleString("ru-RU")}</span>
                      <small>{item.state === "exhausted" ? "Лимит исчерпан" : item.state === "disabled" ? "Недоступно на тарифе" : item.source === "override" ? "Индивидуальные условия" : "Доступно"}</small>
                    </li>)}
                  </ul>}
                </section>
                <section>
                  <h3>Последние посещения</h3>
                  {!data.recentVisits.length ? (
                    <p>Посещений ещё нет.</p>
                  ) : (
                    <ul className={styles.rows}>
                      {data.recentVisits.map((visit) => (
                        <li key={visit.id}>
                          <strong>
                            {visit.customerName || "Удалённый гость"}
                          </strong>
                          <small>
                            {date(visit.createdAt)} ·{" "}
                            {visit.branch || "Филиал не указан"}
                          </small>
                          <small>{visit.points} бонусов начислено</small>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button onClick={() => setMode("visits")}>
                    Журнал посещений
                  </button>
                </section>
                <section>
                  <h3>Обращения</h3>
                  {!data.supportRequests.length ? (
                    <p>Обращений ещё нет.</p>
                  ) : (
                    <ul className={styles.rows}>
                      {data.supportRequests.map((item) => (
                        <li key={item.id}>
                          <strong>{item.subject}</strong>
                          <small>
                            {labels[item.status] || item.status} ·{" "}
                            {date(item.createdAt)}
                          </small>
                          <details>
                            <summary>Текст обращения</summary>
                            <p>{item.message}</p>
                          </details>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
              <section>
                <h3>Результаты рассылок</h3>
                <p>
                  Посещения получателей в течение 7 дней после отправки. Это
                  наблюдение, а не доказанный эффект рекламы.
                </p>
                {!data.campaigns.length ? (
                  <p>Рассылок ещё нет.</p>
                ) : (
                  data.campaigns.map((campaign) => (
                    <article key={campaign.id} className={styles.campaign}>
                      <strong>{campaign.name}</strong>
                      <small>
                        {campaign.channel === "telegram" ? "Telegram" : "Email"}{" "}
                        · {labels[campaign.status] || campaign.status}
                        {campaign.sentAt ? ` · ${date(campaign.sentAt)}` : ""}
                      </small>
                      {campaign.channel === "email" &&
                      data.emailTransport !== "external" ? (
                        <p>
                          Реальная доставка email не подтверждена: используется
                          тестовая почта или транспорт неизвестен. Результат
                          отправок не показываем.
                        </p>
                      ) : (
                        <>
                          <div className={styles.campaignMetrics}>
                            <div>
                              <strong>{campaign.recipients}</strong>
                              <span>В аудитории</span>
                            </div>
                            <div>
                              <strong>{campaign.sentRecipients}</strong>
                              <span>
                                Принято{" "}
                                {campaign.channel === "telegram"
                                  ? "Telegram"
                                  : "SMTP"}
                              </span>
                            </div>
                            <div>
                              <strong>{campaign.uniqueVisitors}</strong>
                              <span>Гостей пришло за 7 дней</span>
                            </div>
                          </div>
                          <small>
                            Ошибок отправки: {campaign.failedRecipients} ·
                            Действительных посещений: {campaign.visits}.
                            Принятая отправка не подтверждает прочтение. Пока 7
                            дней не истекли, результат неполный.
                          </small>
                        </>
                      )}
                    </article>
                  ))
                )}
              </section>
              <section>
                <h3>Последние действия</h3>
                {!data.audit.length ? (
                  <p>Событий ещё нет.</p>
                ) : (
                  <ul className={styles.rows}>
                    {data.audit.map((item) => (
                      <li key={item.id}>
                        <strong>{actions[item.action] || item.action}</strong>
                        <small>
                          {item.actorName ||
                            "Система или удалённый пользователь"}{" "}
                          · {date(item.createdAt)}
                        </small>
                        {item.reason && <p>Причина: {item.reason}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <small>
                Обновлено {date(data.asOf)}. Показаны последние 10 посещений,
                обращений и рассылок, 20 действий.
              </small>
            </>
          )}
        </>
      )}
    </div>
  );
}
