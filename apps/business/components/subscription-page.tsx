"use client";
import { useEffect, useState } from "react";
import { Check, CreditCard, LockKeyhole } from "lucide-react";
import { api } from "@/lib/api";
import { POS_INTEGRATIONS_ENABLED } from "@/lib/pos-integrations";
import { subscriptionStatusLabel } from "@/lib/labels";
import { SectionShell } from "./section-shell";
import Link from "next/link";
import { Notice } from "./management-shared";
import { API_URL } from "@/lib/api";
import { fallbackPlans, isCommerciallyVisibleModule, planPresentation, type PlanDefinition } from "@/lib/plans";
import { SubscriptionCapacity } from "./subscription-capacity";
import { LoadingPlaceholder } from "./loading-placeholder";

type Subscription = {
  plan: string;
  tier?: string;
  status: string;
  amount: number;
  currency: string;
  billingPeriod?: string;
  currentPeriodEndsAt?: string;
  remainingDays?: number;
  modules?: string[];
  entitlements?: Record<string, { enabled: boolean; limit?: number | null }>;
};
type SubscriptionModule = { code:string; name:string; enabled:boolean; available:boolean; requiredPlan:string };
const lifecycleCopy: Record<string, { date: string; action: string; request: string }> = {
  trial: { date: "Пробный период до", action: "Активировать тариф", request: "активация тарифа" },
  active: { date: "Период действует до", action: "Продлить тариф", request: "продление тарифа" },
  expired: { date: "Период завершён", action: "Продлить тариф", request: "продление тарифа" },
  cancelled: { date: "Конец расчётного периода", action: "Возобновить тариф", request: "возобновление тарифа" },
  past_due: { date: "Конец расчётного периода", action: "Уточнить оплату", request: "оплата тарифа" },
};

function contactHref(request: string, plan: string, annual: boolean) {
  return `mailto:hello@tappix.kz?subject=${encodeURIComponent(`Tappix: ${request} ${plan} (${annual ? "годовая оплата" : "ежемесячная оплата"})`)}`;
}

export function SubscriptionPage() {
  const [value, setValue] = useState<Subscription | null>(null);
  const [modules, setModules] = useState<SubscriptionModule[]>([]);
  const [plans, setPlans] = useState<PlanDefinition[]>(fallbackPlans);
  const [annual, setAnnual] = useState(false);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setMsg("");
    Promise.all([api<Subscription>("/subscription", { signal: controller.signal }),api<SubscriptionModule[]>("/modules", { signal: controller.signal })])
      .then(([subscription,moduleItems])=>{if (!controller.signal.aborted) {setValue(subscription);setAnnual(subscription.billingPeriod==="yearly");setModules(moduleItems)}})
      .catch((error) => { if (!controller.signal.aborted) setMsg(error instanceof Error ? error.message : "Не удалось загрузить подписку"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    fetch(`${API_URL}/public/plans`).then(response => response.json()).then(result => result.success && setPlans(result.data)).catch(() => {});
  }, []);
  const copy = lifecycleCopy[value?.status === "canceled" ? "cancelled" : value?.status ?? ""]
    ?? { date: "Конец расчётного периода", action: "Обсудить подписку", request: "вопрос о тарифе" };
  const endDate = value?.currentPeriodEndsAt ? new Date(value.currentPeriodEndsAt) : null;
  return (
    <SectionShell
      active="/subscription"
      title="Подписка"
      subtitle="Тариф и доступные возможности"
    >
      {loading && <LoadingPlaceholder label="Загружаем подписку" cards />}
      {!loading && msg && <div role="alert"><Notice text={msg} /><button type="button" onClick={() => setAttempt(value => value + 1)}>Повторить загрузку</button></div>}
      {value && (
        <>
          <div className="subscription-card current-plan-card">
            <span className="entity-icon">
              <CreditCard />
            </span>
            <p>Текущий тариф</p>
            <h2>{value.plan}</h2>
            {value.status === "trial" ? <strong>Пробный доступ</strong> : <strong>
              {value.amount.toLocaleString("ru-RU")} {value.currency} / {value.billingPeriod==="yearly"?"год":"месяц"}
            </strong>}
            <div className="subscription-meta">
              <span>
                Статус <b>{subscriptionStatusLabel(value.status)}</b>
              </span>
              <span>
                Период <b>{value.billingPeriod==="yearly"?"Годовой":"Ежемесячный"}</b>
              </span>
              <span>
                {copy.date}{" "}
                <b>
                  {endDate && Number.isFinite(endDate.getTime())
                    ? endDate.toLocaleDateString("ru-RU")
                    : "Дата не указана"}
                </b>
              </span>
              {value.status === "trial" && typeof value.remainingDays === "number" && Number.isFinite(value.remainingDays) && value.remainingDays >= 0 && <span>До окончания <b>{value.remainingDays} дней осталось</b></span>}
            </div>
            <div className="subscription-live-state">
              <div><Check/><span><b>Доступные модули: {modules.filter(module=>module.enabled&&isCommerciallyVisibleModule(module.code, POS_INTEGRATIONS_ENABLED)).length}</b><small>Для внешних сервисов может потребоваться настройка</small></span></div>
              <Link href="/modules">Все возможности</Link>
            </div>
            <a className="primary-action" href="#plans">
              Сравнить тарифы
            </a>
          </div>
          <SubscriptionCapacity />
          <section className="subscription-capabilities">
            <header><div><span>ВОЗМОЖНОСТИ ТАРИФА</span><h2>Что доступно по подписке</h2><p>Включённые модули могут требовать отдельной настройки.</p></div>{POS_INTEGRATIONS_ENABLED && <Link href="/integrations">Открыть интеграции</Link>}</header>
            <div>{modules.filter(module=>isCommerciallyVisibleModule(module.code, POS_INTEGRATIONS_ENABLED)).map(module=><article className={module.enabled?"enabled":module.available?"available":"locked"} key={module.code}><span>{module.enabled?<Check/>:<LockKeyhole/>}</span><div><strong>{module.name}</strong><small>{module.enabled?(module.code==="email"?"Нужна настроенная доставка":"Включено в тариф"):module.available?"Доступно — требуется настройка":`Доступно с тарифа ${module.requiredPlan}`}</small></div><b>{module.enabled?(module.code==="email"?"Настроить":"Доступно"):module.available?"Настроить":module.requiredPlan}</b></article>)}</div>
          </section>
          <section className="pricing-section" id="plans">
            <div className="pricing-heading">
              <span>ТАРИФЫ TAPPIX</span>
              <h2>Тариф под задачи заведения</h2>
              <p>
                Стандартные условия тарифов. Индивидуальные лимиты вашей компании указаны выше.
              </p>
              {value.status === "trial" && <p>Стоимость после активации</p>}
              <div className="billing-switch" role="group" aria-label="Период оплаты"><button aria-pressed={!annual} className={!annual ? "active" : ""} onClick={() => setAnnual(false)}>Ежемесячно</button><button aria-pressed={annual} className={annual ? "active" : ""} onClick={() => setAnnual(true)}>За год</button></div>
            </div>
            <div className="pricing-grid">
              {plans.map((plan) => {
                const current = value.tier === plan.id;
                const presentation = planPresentation[plan.id];
                return (
                  <article
                    className={
                      current ? "pricing-card current" : "pricing-card"
                    }
                    key={plan.name}
                  >
                    {current && <b className="current-ribbon">Ваш тариф</b>}
                    <h3>{plan.name}</h3>
                    <p>{presentation.description}</p>
                    <p>{presentation.locations}</p>
                    <strong>
                      {(annual ? plan.annualPrice : plan.monthlyPrice).toLocaleString("ru-RU")} ₸{" "}
                      <small>/ {annual ? "год" : "месяц"}</small>
                    </strong>
                    {annual&&<p className="effective-monthly">Эквивалент {(plan.annualPrice/12).toLocaleString("ru-RU",{maximumFractionDigits:0})} ₸ в месяц</p>}
                    <ul>
                      {presentation.features.map((x) => (
                        <li key={x}>
                          <Check />
                          {x}
                        </li>
                      ))}
                    </ul>
                    <a className="pricing-contact" href={contactHref(current ? copy.request : "смена тарифа на", plan.name, annual)}>
                      {current ? copy.action : "Написать о смене тарифа"}
                    </a>
                  </article>
                );
              })}
            </div>
          </section>
        </>
      )}
    </SectionShell>
  );
}
