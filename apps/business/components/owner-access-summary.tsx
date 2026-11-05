"use client";

import Link from "next/link";
import { ArrowRight, CalendarDays, CreditCard } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { subscriptionStatusLabel } from "@/lib/labels";
import styles from "./owner-access-summary.module.css";

type SubscriptionSummary = {
  plan?: string;
  status?: string;
  currentPeriodEndsAt?: string;
  remainingDays?: number;
};

function dateLabel(value?: string) {
  if (!value) return "Не указан";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Не указан" : date.toLocaleDateString("ru-RU");
}

export function OwnerAccessSummary() {
  const [value, setValue] = useState<SubscriptionSummary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api<SubscriptionSummary>("/subscription", { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setValue(result && typeof result === "object" ? result : {});
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);

  if (failed) {
    return (
      <aside className={`${styles.summary} ${styles.unavailable}`} role="status">
        <CreditCard aria-hidden="true" />
        <div><strong>Статус доступа временно недоступен</strong><span>Аналитика продолжает работать. Проверьте тариф отдельно.</span></div>
        <Link href="/subscription">Открыть тариф <ArrowRight aria-hidden="true" /></Link>
      </aside>
    );
  }

  if (!value) return <div className={styles.skeleton} aria-label="Загружаем тариф и доступ" aria-busy="true" />;

  const healthy = value.status === "active" || value.status === "trial";
  const days = typeof value.remainingDays === "number" && Number.isFinite(value.remainingDays) && value.remainingDays >= 0
    ? Math.floor(value.remainingDays)
    : null;
  const termLabel = healthy && days !== null ? `Осталось ${days} дней`
    : value.status === "expired" || value.status === "cancelled" || value.status === "past_due"
      ? "Срок закончился"
      : "Срок доступа";

  return (
    <section className={`${styles.summary} ${healthy ? styles.healthy : styles.attention}`} aria-label="Тариф и доступ">
      <div className={styles.icon}><CreditCard aria-hidden="true" /></div>
      <div className={styles.plan}>
        <span>Тариф и доступ</span>
        <strong>{value.plan || "Не назначен"}</strong>
      </div>
      <div className={styles.status}>
        <span>Статус</span>
        <strong>{subscriptionStatusLabel(value.status) || "Не указан"}</strong>
      </div>
      <div className={styles.term}>
        <CalendarDays aria-hidden="true" />
        <span>{termLabel}<small>{healthy ? "до" : "Дата окончания:"} {dateLabel(value.currentPeriodEndsAt)}</small></span>
      </div>
      <Link href="/subscription">Тариф и лимиты <ArrowRight aria-hidden="true" /></Link>
    </section>
  );
}
