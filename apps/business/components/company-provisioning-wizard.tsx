"use client";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Building2, Check, Layers3, ShieldCheck, Sparkles, UserRound, X } from "lucide-react";

type RequestFn = (path: string, init?: RequestInit) => Promise<any>;
type Plan = {
  code: string;
  name: string;
  monthlyPrice: number;
  currency: string;
  status: string;
  entitlements: Record<string, { enabled: boolean; limit?: number | null }>;
};
const steps = [
  { title: "Компания", icon: Building2 },
  { title: "Владелец", icon: UserRound },
  { title: "Тариф", icon: Sparkles },
  { title: "Модули", icon: Layers3 },
  { title: "Подтверждение", icon: ShieldCheck },
];
const moduleOptions = [
  ["loyalty", "Программа посещений"], ["rewards", "Подарки"], ["analytics", "Аналитика"],
  ["whatsapp", "WhatsApp"], ["reviews", "Отзывы"], ["booking", "Онлайн-запись"],
  ["api", "API"], ["website", "Mini Site"],
];
const limitOptions = [
  { field: "customerLimit", code: "customers", label: "Клиенты", inputLabel: "Лимит клиентов", min: 1 },
  { field: "staffLimit", code: "staff", label: "Сотрудники", inputLabel: "Лимит сотрудников", min: 1 },
  { field: "smartLinkLimit", code: "smart_links", label: "NFC/QR-точки", inputLabel: "Лимит NFC/QR-точек", min: 1 },
  { field: "messageLimit", code: "messages_monthly", label: "Сообщения в месяц", inputLabel: "Сообщений в месяц", min: 0 },
] as const;
type LimitField = typeof limitOptions[number]["field"];
const initial = {
  company: { name: "", legalName: "", category: "dentistry", phone: "", whatsApp: "", instagram: "", address: "", city: "Алматы", timezone: "Asia/Almaty", language: "ru", currency: "KZT", logoURL: "", slug: "" },
  owner: { firstName: "", lastName: "", phone: "", email: "", temporaryPassword: "", mustChangePassword: true },
  subscription: { plan: "", status: "trial", startDate: "", endDate: "", trialDays: 7 },
  modules: ["loyalty", "rewards"],
};

function planLimit(plan: Plan, code: string) {
  const entitlement = plan.entitlements[code];
  if (!entitlement?.enabled) return "Не включено";
  return entitlement.limit == null ? "Без ограничений" : entitlement.limit.toLocaleString("ru-RU");
}

function planPrice(plan: Plan) {
  return `${plan.monthlyPrice.toLocaleString("ru-RU")} ${plan.currency}`;
}

export function CompanyProvisioningWizard({ request, onClose, onCreated }: {
  request: RequestFn;
  onClose: () => void;
  onCreated: (data: any) => void;
}) {
  const [step, setStep] = useState(0);
  const [data, setData] = useState(initial);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState("");
  const [plansReload, setPlansReload] = useState(0);
  const [customLimits, setCustomLimits] = useState(false);
  const [limitValues, setLimitValues] = useState<Record<LimitField, string>>({
    customerLimit: "", staffLimit: "", smartLinkLimit: "", messageLimit: "",
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPlansLoading(true);
    setPlansError("");
    request("/admin/plans").then((items: Plan[]) => {
      if (cancelled) return;
      const available = items.filter(item => item.status === "active");
      setPlans(available);
      setData(current => ({
        ...current,
        subscription: {
          ...current.subscription,
          plan: available.some(item => item.code === current.subscription.plan)
            ? current.subscription.plan : available[0]?.code || "",
        },
      }));
      if (!available.length) setPlansError("Нет доступных тарифов.");
    }).catch(() => {
      if (cancelled) return;
      setPlans([]);
      setPlansError("Не удалось загрузить тарифы.");
    }).finally(() => {
      if (!cancelled) setPlansLoading(false);
    });
    return () => { cancelled = true; };
  }, [request, plansReload]);

  const plan = plans.find(item => item.code === data.subscription.plan);
  const planReady = !plansLoading && !plansError && !!plan;
  const summary = useMemo(() => moduleOptions.filter(item => data.modules.includes(item[0])), [data.modules]);
  const individualLimits: Partial<Record<LimitField, number>> = {};
  if (customLimits) {
    for (const { field } of limitOptions) {
      if (limitValues[field] !== "") individualLimits[field] = Number(limitValues[field]);
    }
  }
  const period = data.subscription.endDate
    ? `до ${data.subscription.endDate}`
    : data.subscription.status === "trial"
      ? `${data.subscription.trialDays > 0 ? data.subscription.trialDays : 7} дней`
      : "1 месяц";

  function company(key: string, value: string) {
    setData({ ...data, company: { ...data.company, [key]: value } });
  }
  function owner(key: string, value: string | boolean) {
    setData({ ...data, owner: { ...data.owner, [key]: value } });
  }
  function subscription(key: string, value: string | number) {
    setData({ ...data, subscription: { ...data.subscription, [key]: value } });
  }
  function next() {
    setError("");
    if (step === 0 && (!data.company.name || !data.company.slug || !data.company.category)) {
      setError("Заполните название, категорию и адрес страницы");
      return;
    }
    if (step === 1 && (!data.owner.firstName || !data.owner.email || data.owner.temporaryPassword.length < 8)) {
      setError("Заполните владельца и временный пароль от 8 символов");
      return;
    }
    setStep(Math.min(4, step + 1));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || (step >= 2 && !planReady)) return;
    if (step >= 2 && limitOptions.some(({ field, min }) => {
      const value = individualLimits[field];
      return value !== undefined && (!Number.isSafeInteger(value) || value < min);
    })) {
      setError("Проверьте индивидуальные лимиты: нужны целые числа в допустимом диапазоне.");
      return;
    }
    if (step < 4) {
      next();
      return;
    }
    setSaving(true);
    setError("");
    const { trialDays, ...subscriptionData } = data.subscription;
    try {
      const result = await request("/admin/companies/provision", {
        method: "POST",
        body: JSON.stringify({
          ...data,
          subscription: {
            ...subscriptionData,
            ...(subscriptionData.status === "trial" ? { trialDays } : {}),
            ...individualLimits,
          },
        }),
      });
      localStorage.removeItem("tappix_company_draft");
      onCreated(result);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Не удалось создать компанию");
    } finally {
      setSaving(false);
    }
  }
  function toggleModule(code: string) {
    setData({ ...data, modules: data.modules.includes(code) ? data.modules.filter(item => item !== code) : [...data.modules, code] });
  }

  return (
    <div className="provision-backdrop">
      <form className="provision-wizard" onSubmit={submit}>
        <header>
          <div><span>УПРАВЛЕНИЕ КОМПАНИЯМИ</span><h2>Создать компанию</h2></div>
          <button type="button" aria-label="Закрыть" onClick={onClose}><X /></button>
        </header>
        <nav aria-label="Этапы создания">
          {steps.map((item, index) => (
            <button type="button" className={index === step ? "active" : index < step ? "done" : ""}
              onClick={() => index < step && setStep(index)} disabled={saving} key={item.title}>
              <span>{index < step ? <Check /> : <item.icon />}</span>
              <small>Шаг {index + 1}</small><strong>{item.title}</strong>
            </button>
          ))}
        </nav>
        <main>
          {error && <div className="provision-error" role="alert">{error}</div>}
          {step === 0 && (
            <section>
              <div className="provision-heading"><h3>Информация о компании</h3></div>
              <div className="provision-grid">
                <label>Название *<input value={data.company.name} onChange={event => company("name", event.target.value)} autoFocus required /></label>
                <label>Юридическое название<input value={data.company.legalName} onChange={event => company("legalName", event.target.value)} /></label>
                <label>Категория *<select value={data.company.category} onChange={event => company("category", event.target.value)}>
                  <option value="dentistry">Стоматология</option><option value="beauty">Салон красоты</option>
                  <option value="cafe">Кофейня</option><option value="retail">Розница</option>
                  <option value="flowers">Цветочный магазин</option><option value="other">Другое</option>
                </select></label>
                <label>Адрес страницы *<input value={data.company.slug} onChange={event => company("slug", event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" placeholder="dentline" required /></label>
                <label>Телефон<input value={data.company.phone} onChange={event => company("phone", event.target.value)} /></label>
                <label>WhatsApp<input value={data.company.whatsApp} onChange={event => company("whatsApp", event.target.value)} /></label>
                <label>Instagram<input value={data.company.instagram} onChange={event => company("instagram", event.target.value)} /></label>
                <label>Город<input value={data.company.city} onChange={event => company("city", event.target.value)} /></label>
                <label className="wide">Адрес<input value={data.company.address} onChange={event => company("address", event.target.value)} /></label>
                <label>Часовой пояс<select value={data.company.timezone} onChange={event => company("timezone", event.target.value)}>
                  <option>Asia/Almaty</option><option>Asia/Aqtobe</option><option>Asia/Aqtau</option>
                </select></label>
                <label>Валюта<select value={data.company.currency} onChange={event => company("currency", event.target.value)}><option>KZT</option><option>USD</option><option>RUB</option></select></label>
                <label className="wide">URL логотипа<input type="url" value={data.company.logoURL} onChange={event => company("logoURL", event.target.value)} /></label>
              </div>
            </section>
          )}
          {step === 1 && (
            <section>
              <div className="provision-heading"><h3>Владелец бизнеса</h3></div>
              <div className="provision-grid">
                <label>Имя *<input value={data.owner.firstName} onChange={event => owner("firstName", event.target.value)} required autoFocus /></label>
                <label>Фамилия<input value={data.owner.lastName} onChange={event => owner("lastName", event.target.value)} /></label>
                <label>Телефон<input value={data.owner.phone} onChange={event => owner("phone", event.target.value)} /></label>
                <label>Email *<input type="email" value={data.owner.email} onChange={event => owner("email", event.target.value)} required /></label>
                <label className="wide">Временный пароль *<input type="text" minLength={8} value={data.owner.temporaryPassword} onChange={event => owner("temporaryPassword", event.target.value)} required /></label>
                <label className="provision-check wide"><input type="checkbox" checked={data.owner.mustChangePassword} onChange={event => owner("mustChangePassword", event.target.checked)} />Потребовать сменить пароль при первом входе</label>
              </div>
            </section>
          )}
          {step === 2 && (
            <section>
              <div className="provision-heading"><h3>Тариф и лимиты</h3></div>
              {plansLoading && <p role="status">Загружаем тарифы...</p>}
              {plansError && (
                <div className="provision-error" role="alert">
                  <p>{plansError}</p>
                  <button type="button" onClick={() => setPlansReload(value => value + 1)}>Повторить загрузку</button>
                </div>
              )}
              {!plansLoading && !plansError && (
                <div className="plan-picker">
                  {plans.map(item => (
                    <button type="button" className={data.subscription.plan === item.code ? "selected" : ""}
                      aria-pressed={data.subscription.plan === item.code} onClick={() => subscription("plan", item.code)} key={item.code}>
                      <span>{item.name}</span><strong>{planPrice(item)}</strong><small>в месяц</small>
                      {limitOptions.map(limit => <small key={limit.code}>{limit.label}: {planLimit(item, limit.code)}</small>)}
                    </button>
                  ))}
                </div>
              )}
              <div className="provision-grid">
                <label>Статус<select value={data.subscription.status} onChange={event => subscription("status", event.target.value)}>
                  <option value="trial">Пробный период</option><option value="active">Активная подписка</option>
                </select></label>
                {data.subscription.status === "trial" && (
                  <label>Пробный период, дней<input type="number" min="0" value={data.subscription.trialDays} onChange={event => subscription("trialDays", Number(event.target.value))} /></label>
                )}
                <label>Дата начала<input type="date" value={data.subscription.startDate} onChange={event => subscription("startDate", event.target.value)} /></label>
                <label>Дата окончания<input type="date" value={data.subscription.endDate} onChange={event => subscription("endDate", event.target.value)} /></label>
                {planReady && (
                  <label className="provision-check wide">
                    <input type="checkbox" checked={customLimits} onChange={event => setCustomLimits(event.target.checked)} />
                    Индивидуальные лимиты
                  </label>
                )}
                {planReady && customLimits && limitOptions.map(limit => (
                  <label key={limit.field}>{limit.inputLabel}
                    <input type="number" min={limit.min} step="1" value={limitValues[limit.field]}
                      placeholder={planLimit(plan!, limit.code)}
                      onChange={event => setLimitValues({ ...limitValues, [limit.field]: event.target.value })} />
                  </label>
                ))}
              </div>
            </section>
          )}
          {step === 3 && (
            <section>
              <div className="provision-heading"><h3>Доступные модули</h3></div>
              <div className="module-picker">{moduleOptions.map(([code, label]) => (
                <label className={data.modules.includes(code) ? "selected" : ""} key={code}>
                  <input type="checkbox" checked={data.modules.includes(code)} onChange={() => toggleModule(code)} />
                  <span><Layers3 /><strong>{label}</strong><small>{data.modules.includes(code) ? "Будет подключён" : "Отключён"}</small></span>
                  <i>{data.modules.includes(code) ? <Check /> : null}</i>
                </label>
              ))}</div>
            </section>
          )}
          {step === 4 && (
            <section>
              <div className="provision-heading"><h3>Проверка и создание</h3></div>
              <div className="provision-review">
                <article><Building2 /><div><small>КОМПАНИЯ</small><strong>{data.company.name}</strong>
                  <span>{data.company.slug} · {data.company.category} · {data.company.city}</span></div></article>
                <article><UserRound /><div><small>ВЛАДЕЛЕЦ</small><strong>{data.owner.firstName} {data.owner.lastName}</strong>
                  <span>{data.owner.email}</span></div></article>
                <article><Sparkles /><div><small>ПОДПИСКА</small><strong>{plan?.name}</strong>
                  {plan && <span>{planPrice(plan)} в месяц</span>}
                  {data.subscription.status === "trial" && <span>Пробный период бесплатно</span>}
                  <span>{data.subscription.status === "trial" ? "Пробный период" : "Активная подписка"} · {period}</span>
                  {data.subscription.startDate && <span>Начало: {data.subscription.startDate}</span>}
                  {plan && limitOptions.map(limit => (
                    <span key={limit.code}>{limit.label}: {individualLimits[limit.field] !== undefined
                      ? individualLimits[limit.field]!.toLocaleString("ru-RU")
                      : planLimit(plan, limit.code)}</span>
                  ))}
                </div></article>
                <article><Layers3 /><div><small>МОДУЛИ</small><strong>{summary.length} подключено</strong>
                  <span>{summary.map(item => item[1]).join(", ")}</span></div></article>
              </div>
              <div className="provision-will-create"><Check /><p>Компания, аккаунт владельца, подписка, основной филиал и гостевая ссылка готовы к созданию.</p></div>
            </section>
          )}
        </main>
        <footer>
          <button type="button" disabled={step === 0 || saving} onClick={() => setStep(step - 1)}><ArrowLeft />Назад</button>
          <span>Шаг {step + 1} из 5</span>
          <button className="primary" disabled={saving || (step >= 2 && !planReady)} type="submit">
            {step === 4 ? (saving ? "Создаём компанию..." : "Создать компанию") : "Продолжить"}{step < 4 && <ArrowRight />}
          </button>
        </footer>
      </form>
    </div>
  );
}
