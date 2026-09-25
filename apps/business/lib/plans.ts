export type PlanDefinition = {
  id: "starter" | "growth" | "pro";
  name: string;
  monthlyPrice: number;
  annualPrice: number;
  currency: string;
  trialDays: number;
  description: string;
  highlighted: boolean;
};

export const planPresentation = {
  starter: {
    locations: "1 филиал",
    features: ["Клиентская база и история визитов", "QR/NFC-карта и сканер сотрудника", "Штампы, бонусы и награды", "Показатели посещений", "До 500 клиентов, 2 сотрудника и 2 QR/NFC-точки"],
  },
  growth: {
    locations: "До 3 филиалов",
    features: ["Всё из Start", "До 5 000 клиентов и 10 сотрудников", "До 20 QR/NFC-точек", "Сегменты и аналитика возврата", "Email-кампании при настроенной доставке"],
  },
  pro: {
    locations: "До 100 филиалов",
    features: ["Всё из Pro", "До 50 000 клиентов и 50 сотрудников", "До 200 QR/NFC-точек", "Сводка по филиалам", "Увеличенные лимиты для сети"],
  },
} as const;

export const fallbackPlans: PlanDefinition[] = [
  { id: "starter", name: "Start", monthlyPrice: 9990, annualPrice: 99900, currency: "KZT", trialDays: 7, description: "Для малого бизнеса и первой точки", highlighted: false },
  { id: "growth", name: "Pro", monthlyPrice: 14990, annualPrice: 149900, currency: "KZT", trialDays: 7, description: "Для растущего бизнеса и автоматизации", highlighted: true },
  { id: "pro", name: "Business", monthlyPrice: 24990, annualPrice: 249900, currency: "KZT", trialDays: 7, description: "Для сетей и нескольких филиалов", highlighted: false },
];

// The module registry also contains unfinished integrations and delivery channels.
export function isCommerciallyVisibleModule(code: string, posEnabled: boolean): boolean {
  return !["api", "sms", "telegram"].includes(code) && (code !== "integrations" || posEnabled);
}
