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
export function SubscriptionPage() {
  const [value, setValue] = useState<Subscription | null>(null);
  const [modules, setModules] = useState<SubscriptionModule[]>([]);
  const [plans, setPlans] = useState<PlanDefinition[]>(fallbackPlans);
  const [annual, setAnnual] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    Promise.all([api<Subscription>("/subscription"),api<SubscriptionModule[]>("/modules")])
      .then(([subscription,moduleItems])=>{setValue(subscription);setAnnual(subscription.billingPeriod==="yearly");setModules(moduleItems)})
      .catch((e) => setMsg(e.message));
  }, []);
  useEffect(() => {
    fetch(`${API_URL}/public/plans`).then(response => response.json()).then(result => result.success && setPlans(result.data)).catch(() => {});
  }, []);
  return (
    <SectionShell
      active="/subscription"
      title="Подписка"
      subtitle="Тариф и доступные возможности"
    >
      <Notice text={msg} />
      {value && (
        <>
          <div className="subscription-card current-plan-card">
            <span className="entity-icon">
              <CreditCard />
            </span>
            <p>Текущий тариф</p>
            <h2>{value.plan}</h2>
            <strong>
              {value.amount.toLocaleString("ru-RU")} {value.currency} / {value.billingPeriod==="yearly"?"год":"месяц"}
            </strong>
            <div className="subscription-meta">
              <span>
                Статус <b>{subscriptionStatusLabel(value.status)}</b>
              </span>
              <span>
                Период <b>{value.billingPeriod==="yearly"?"Годовой":"Ежемесячный"}</b>
              </span>
              <span>
                Следующее продление{" "}
                <b>
                  {value.currentPeriodEndsAt
                    ? new Date(value.currentPeriodEndsAt).toLocaleDateString(
                        "ru-RU",
                      )
                    : "Пробный период"}
                </b>
              </span>
              {value.status === "trial" && <span>Пробный период <b>{value.remainingDays || 0} дней осталось</b></span>}
            </div>
            <div className="subscription-live-state">
              <div><Check/><span><b>Доступные модули: {modules.filter(module=>module.enabled&&isCommerciallyVisibleModule(module.code, POS_INTEGRATIONS_ENABLED)).length}</b><small>Для внешних сервисов может потребоваться настройка</small></span></div>
              <Link href="/modules">Все возможности</Link>
            </div>
            <a className="primary-action" href="#plans">
              Сравнить тарифы
            </a>
          </div>
          <section className="subscription-capabilities">
            <header><div><span>ВОЗМОЖНОСТИ ТАРИФА</span><h2>Что доступно по подписке</h2><p>Включённые модули могут требовать отдельной настройки.</p></div>{POS_INTEGRATIONS_ENABLED && <Link href="/integrations">Открыть интеграции</Link>}</header>
            <div>{modules.filter(module=>isCommerciallyVisibleModule(module.code, POS_INTEGRATIONS_ENABLED)).map(module=><article className={module.enabled?"enabled":module.available?"available":"locked"} key={module.code}><span>{module.enabled?<Check/>:<LockKeyhole/>}</span><div><strong>{module.name}</strong><small>{module.enabled?(module.code==="email"?"Нужна настроенная доставка":"Включено в тариф"):module.available?"Доступно — требуется настройка":`Доступно с тарифа ${module.requiredPlan}`}</small></div><b>{module.enabled?(module.code==="email"?"Настроить":"Доступно"):module.available?"Настроить":module.requiredPlan}</b></article>)}</div>
          </section>
          <section className="pricing-section" id="plans">
            <div className="pricing-heading">
              <span>ТАРИФЫ TAPPIX</span>
              <h2>Тариф под задачи заведения</h2>
              <p>
                Начните с одной точки. Несколько филиалов и нагрузку согласуем до подключения.
              </p>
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
                    {current ? <button disabled>Подключён</button> : <a className="pricing-contact" href={`mailto:hello@tappix.kz?subject=${encodeURIComponent(`Tappix: смена тарифа на ${plan.name}`)}`}>Написать о смене тарифа</a>}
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
