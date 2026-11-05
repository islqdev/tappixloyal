// Synthetic, fixed data only. No QA tenant, login, database or personal records.
const trend = Array.from({ length: 30 }, (_, index) => ({
  date: `2026-08-${String(index + 1).padStart(2, "0")}`,
  visits: 2 + index % 5,
  customers: 1 + index % 3,
  returning: 1 + index % 2,
  rewards: index % 3,
}));

export const cardAssets = {
  logoUrl: "/tappix-mark.png",
  backgroundUrl: "/marketing/qr-reception.jpg",
};

const visualIdentity = {
  role: "company_owner",
  firstName: "Тестовый",
  lastName: "Владелец",
};

const visualWorkspaces = [{
  id: "visual-workspace",
  name: "Демонстрационная студия",
  slug: "visual-studio",
  role: "company_owner",
  plan: "Business",
  current: true,
}];

export const fixtures: Record<string, unknown> = {
  "/system/compatibility": { contractVersion: 1 },
  "/session/context": { identity: visualIdentity, workspaces: visualWorkspaces },
  // Retain the legacy fixtures for screens that exercise the old endpoints
  // directly while they migrate to the combined session bootstrap.
  "/auth/me": visualIdentity,
  "/workspaces": visualWorkspaces,
  "/branches": [{ id: "visual-branch", name: "Демонстрационный филиал на Центральной", address: "Тестовая улица", active: true }],
  "/subscription": {
    plan: "Business",
    status: "active",
    currentPeriodEndsAt: "2026-09-30T12:00:00Z",
    remainingDays: 30,
  },
  "/dashboard": {
    period: { label: "30 дней", from: "2026-08-01", to: "2026-08-30" },
    metrics: { visits: 120, customers: 60, returning: 45, rewards: 30 },
    previous: { visits: 100, customers: 50, returning: 45, rewards: 40 },
    loyalty: { repeatRate: 35, redemptionRate: 20, closeToReward: 3, averageVisits: 2.5 },
    trend,
    customers: 60,
    onboarding: { program: true, reward: true, device: true, testCustomer: true, launched: true },
  },
  "/customers": {
    items: [
      { id: "visual-customer-1", firstName: "Тестовая", lastName: "Посетительница Первая", phone: "+7 000 000 00 01", totalVisits: 8, totalPoints: 160, level: "silver", segment: "loyal", status: "active", createdAt: "2026-08-01T12:00:00Z", lastVisit: "2026-08-29T12:00:00Z", lastBranch: "Демонстрационный филиал на Центральной" },
      { id: "visual-customer-2", firstName: "Тестовый", lastName: "Посетитель Второй", phone: "+7 000 000 00 02", totalVisits: 1, totalPoints: 20, level: "basic", segment: "new", status: "active", createdAt: "2026-08-20T12:00:00Z" },
    ],
    pages: 1,
    total: 2,
  },
  "/settings/company": { name: "Демонстрационная студия" },
  "/settings/guest-portal": {
    loyaltyMode: "points", programEnabled: true, cashbackPercent: 5,
    pointsLifetimeDays: 180, maxRedeemPercent: 30,
    stampsTarget: 6, stampReward: "Демонстрационный подарок за посещения", discountValue: 0,
    discountMinCheck: 0, discountStart: 3, discountStep: 2,
    discountMax: 15, visitsPerStep: 3,
    ...cardAssets,
  },
  "/loyalty/rules": { welcomeBonus: 0, pointsPerVisit: 20, birthdayBonus: 0, visitsForReward: 10, rewardName: "Демонстрационный подарок за посещения" },
  "/loyalty/inactive": { items: [] },
  "/reward-definitions": [],
  "/reward-rules": [],
  "/analytics/loyalty-performance": {
    days: 30, hasData: true,
    revenue: { value: 120000, previous: 100000, change: 20 },
    retentionRate: { value: 35, previous: 30, change: 5 },
    activeMembers: { value: 60, previous: 50, change: 20 },
    memberCheck: 5000, guestCheck: 4000, checkUplift: 25,
    memberReceipts: 24, guestReceipts: 10,
    trend: trend.map(point => ({ date: point.date, revenue: point.visits * 1000, visits: point.visits })),
  },
};
