"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  Ban,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Copy,
  Database,
  GitCompareArrows,
  History,
  KeyRound,
  LoaderCircle,
  MapPin,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Store,
  UserCheck,
  Users,
  Webhook,
  Wrench,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { scheduleSearchRequest } from "@/lib/search-requests";
import { SectionShell } from "./section-shell";
import { OwnerContext } from "./owner-ux-primitives";

type Connection = {
  id: string;
  provider: string;
  name: string;
  status: string;
  authType: string;
  externalAccountId: string;
  lastConnectedAt?: string;
  lastSyncAt?: string;
  lastErrorMessage?: string;
};
type SyncResult = {
  received?: number;
  processed?: number;
  created?: number;
  updated?: number;
  skipped?: number;
  failed?: number;
};
type SyncStatus = {
  connectionId: string;
  provider: string;
  status: string;
  lastSyncAt?: string;
  jobs: {
    id: string;
    resource: string;
    jobType: string;
    status: string;
    attempts: number;
    lastError: string;
    createdAt: string;
    result?: SyncResult;
  }[];
};
type Branch = { id: string; name: string; address: string; active: boolean };
type LocationMapping = {
  id: string;
  externalLocationId: string;
  externalLocationName: string;
  status: string;
  branchId: string;
  branchName: string;
  updatedAt: string;
};
type Reconciliation = {
  id: string;
  resource: string;
  status: string;
  providerCount: number;
  localCount: number;
  missingCount: number;
  mismatchCount: number;
  repairedCount: number;
  lastError: string;
  createdAt: string;
};
type CustomerLink = {
  id: string;
  externalCustomerId: string;
  normalizedPhone: string;
  status: string;
  matchMethod: string;
  metadata: { reason?: string };
  customerId: string;
  customerName: string;
  customerPhone: string;
  updatedAt: string;
};
type CustomerOption = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
};
type WebhookStatus = {
  id: string;
  name: string;
  status: string;
  secretPrefix: string;
  eventTypes: string[];
  failureCount: number;
  lastDeliveryAt?: string;
  lastSuccessAt?: string;
};
type WebhookDelivery = {
  id: string;
  eventType: string;
  eventId: string;
  direction: string;
  status: string;
  attempts: number;
  lastError: string;
  createdAt: string;
};
type WebhookSecret = { url: string; secret: string; notice: string };
const providers = [
  {
    code: "poster",
    name: "Poster",
    description: "Филиалы, клиенты и чеки за 90 дней",
    ready: true,
    color: "#7157e8",
  },
  {
    code: "syrve",
    name: "iiko / Syrve",
    description: "Рестораны, заказы и гости",
    ready: false,
    color: "#ee6f3d",
  },
  {
    code: "rkeeper",
    name: "r_keeper",
    description: "Чеки и программа лояльности",
    ready: false,
    color: "#d33f52",
  },
  {
    code: "1c",
    name: "1С",
    description: "Продажи, товары и контрагенты",
    ready: false,
    color: "#dfb512",
  },
  {
    code: "moysklad",
    name: "МойСклад",
    description: "Retail-продажи и остатки",
    ready: false,
    color: "#2c91d8",
  },
  {
    code: "kaspi",
    name: "Kaspi",
    description: "Платежи как источник транзакций",
    ready: false,
    color: "#e94249",
  },
];

export function IntegrationsPage() {
  const [connections, setConnections] = useState<Connection[]>([]),
    [selected, setSelected] = useState(""),
    [detailId, setDetailId] = useState(""),
    [detailTab, setDetailTab] = useState<
      "locations" | "customers" | "realtime" | "history"
    >("locations"),
    [mappings, setMappings] = useState<LocationMapping[]>([]),
    [branches, setBranches] = useState<Branch[]>([]),
    [customerLinks, setCustomerLinks] = useState<CustomerLink[]>([]),
    [customerOptions, setCustomerOptions] = useState<CustomerOption[]>([]),
    [customerSearch, setCustomerSearch] = useState(""),
    [resolvingLink, setResolvingLink] = useState(""),
    [webhook, setWebhook] = useState<WebhookStatus | null>(null),
    [webhookSecret, setWebhookSecret] = useState<WebhookSecret | null>(null),
    [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]),
    [reconciliations, setReconciliations] = useState<Reconciliation[]>([]),
    [detailLoading, setDetailLoading] = useState(false),
    [sync, setSync] = useState<Record<string, SyncStatus>>({}),
    [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [syncing, setSyncing] = useState("");
  async function load() {
    setLoading(true);
    setError("");
    try {
      const items = await api<Connection[]>("/integration-connections");
      setConnections(items);
      const statuses = await Promise.allSettled(
        items.map((item) =>
          api<SyncStatus>(`/integration-connections/${item.id}/sync-status`),
        ),
      );
      const next: Record<string, SyncStatus> = {};
      statuses.forEach((result, index) => {
        if (result.status === "fulfilled") next[items[index].id] = result.value;
      });
      setSync(next);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Не удалось загрузить подключения",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    const value = customerSearch.trim();
    if (!resolvingLink || value.length < 2) {
      setCustomerOptions([]);
      return;
    }
    return scheduleSearchRequest(async (signal) => {
      try {
        const result = await api<{ items: CustomerOption[] }>(
          `/customers?search=${encodeURIComponent(value)}&limit=8`,
          { signal },
        );
        if (!signal.aborted) setCustomerOptions(result.items);
      } catch {
        if (!signal.aborted) setCustomerOptions([]);
      }
    });
  }, [customerSearch, resolvingLink]);

  // Тон плашки задаётся здесь, а не в разметке: до этого catch-блоки клали
  // текст ошибки в ту же строку, что и успех, и плашка с зашитой галочкой
  // показывала «Не удалось подключить Poster» зелёным.
  const ok = (text: string) => setNotice({ text, ok: true });
  const fail = (cause: unknown, fallback: string) =>
    setNotice({ text: cause instanceof Error ? cause.message : fallback, ok: false });
  async function connectPoster(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const form = Object.fromEntries(new FormData(e.currentTarget));
      const connection = await api<{ id: string }>("/integration-connections", {
        method: "POST",
        body: JSON.stringify({
          provider: "poster",
          name: form.name,
          authType: "api_token",
          externalAccountId: form.accountId,
          credentials: { accessToken: form.token },
          config: { importDays: 90 },
        }),
      });
      setSelected("");
      ok("Poster подключён. Теперь запустите первый импорт.");
      await load();
      await startSync(connection.id);
    } catch (requestError) {
      fail(requestError, "Не удалось подключить Poster");
    } finally {
      setSaving(false);
    }
  }
  async function startSync(id: string) {
    setSyncing(id);
    try {
      await api(`/integration-connections/${id}/sync`, {
        method: "POST",
        body: "{}",
      });
      ok("Импорт поставлен в очередь: филиалы, клиенты и чеки.");
      window.setTimeout(() => void load(), 1200);
    } catch (requestError) {
      fail(requestError, "Не удалось запустить импорт");
    } finally {
      setSyncing("");
    }
  }
  async function openDetail(id: string) {
    setDetailId(id);
    setDetailLoading(true);
    setDetailTab("locations");
    setWebhookSecret(null);
    try {
      const [locationItems, branchItems, links, runs, hook, events] =
        await Promise.all([
          api<LocationMapping[]>(
            `/integration-connections/${id}/location-mappings`,
          ),
          api<Branch[]>("/branches"),
          api<CustomerLink[]>(`/integration-connections/${id}/customer-links`),
          api<Reconciliation[]>(
            `/integration-connections/${id}/reconciliations`,
          ),
          api<WebhookStatus | null>(
            `/integration-connections/${id}/inbound-webhook`,
          ),
          api<WebhookDelivery[]>(
            `/webhook-deliveries?connectionId=${encodeURIComponent(id)}`,
          ),
        ]);
      setMappings(locationItems);
      setBranches(branchItems.filter((item) => item.active));
      setCustomerLinks(links);
      setReconciliations(runs);
      setWebhook(hook);
      setDeliveries(events);
    } catch (requestError) {
      fail(requestError, "Не удалось открыть настройки подключения");
    } finally {
      setDetailLoading(false);
    }
  }
  async function mapLocation(mappingId: string, branchId: string) {
    setSaving(true);
    try {
      await api(
        `/integration-connections/${detailId}/location-mappings/${mappingId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            branchId,
            status: branchId ? "mapped" : "unmapped",
          }),
        },
      );
      setMappings((items) =>
        items.map((item) =>
          item.id === mappingId
            ? {
                ...item,
                branchId,
                status: branchId ? "mapped" : "unmapped",
                branchName:
                  branches.find((branch) => branch.id === branchId)?.name || "",
              }
            : item,
        ),
      );
      ok(branchId ? "Филиал сопоставлен" : "Сопоставление сброшено");
    } catch (requestError) {
      fail(requestError, "Не удалось сохранить сопоставление");
    } finally {
      setSaving(false);
    }
  }
  async function retryJob(jobId: string) {
    setSaving(true);
    try {
      await api(`/integration-jobs/${jobId}/retry`, {
        method: "POST",
        body: "{}",
      });
      ok("Задача возвращена в очередь");
      await load();
    } catch (requestError) {
      fail(requestError, "Не удалось повторить задачу");
    } finally {
      setSaving(false);
    }
  }
  async function reconcile() {
    setSaving(true);
    try {
      await api(`/integration-connections/${detailId}/reconcile`, {
        method: "POST",
        body: "{}",
      });
      ok("Сверка чеков запущена");
      window.setTimeout(() => void openDetail(detailId), 1500);
    } catch (requestError) {
      fail(requestError, "Не удалось запустить сверку");
    } finally {
      setSaving(false);
    }
  }
  async function resolveCustomerLink(
    linkId: string,
    customerId: string,
    status = "linked",
  ) {
    setSaving(true);
    try {
      await api(
        `/integration-connections/${detailId}/customer-links/${linkId}`,
        { method: "PATCH", body: JSON.stringify({ customerId, status }) },
      );
      setCustomerLinks((items) =>
        items.map((item) =>
          item.id === linkId
            ? {
                ...item,
                customerId,
                status,
                customerName: customerOptions.find(
                  (customer) => customer.id === customerId,
                )
                  ? `${customerOptions.find((customer) => customer.id === customerId)?.firstName} ${customerOptions.find((customer) => customer.id === customerId)?.lastName}`.trim()
                  : item.customerName,
                customerPhone:
                  customerOptions.find((customer) => customer.id === customerId)
                    ?.phone || item.customerPhone,
              }
            : item,
        ),
      );
      setResolvingLink("");
      setCustomerSearch("");
      setCustomerOptions([]);
      ok(status === "ignored" ? "Запись исключена из импорта" : "Клиенты надёжно связаны");
    } catch (requestError) {
      fail(requestError, "Не удалось сохранить связь");
    } finally {
      setSaving(false);
    }
  }
  async function createWebhook() {
    setSaving(true);
    try {
      const result = await api<WebhookSecret>(
        `/integration-connections/${detailId}/inbound-webhook`,
        { method: "POST", body: "{}" },
      );
      setWebhookSecret(result);
      setWebhook({
        id: "new",
        name: "Poster inbound",
        status: "active",
        secretPrefix: result.secret.slice(0, 8),
        eventTypes: [
          "transaction.completed",
          "transaction.refunded",
          "transaction.cancelled",
        ],
        failureCount: 0,
      });
      ok("Real-time канал создан. Скопируйте URL в Poster.");
    } catch (requestError) {
      fail(requestError, "Не удалось создать webhook");
    } finally {
      setSaving(false);
    }
  }
  const active = connections.filter(
    (item) => item.status !== "disabled",
  ).length;
  const realtimePanel = (
    <div className="webhook-panel">
      {!webhook ? (
        <div className="webhook-setup">
          <span>
            <Radio />
          </span>
          <small>REAL-TIME POS</small>
          <h3>Получайте чеки без ожидания</h3>
          <p>
            Создайте защищённый URL и добавьте его в Poster. Новые продажи и
            возвраты будут обрабатываться сразу.
          </p>
          <ul>
            <li>
              <CheckCircle2 />
              Новые закрытые чеки
            </li>
            <li>
              <CheckCircle2 />
              Возвраты и отмены
            </li>
            <li>
              <CheckCircle2 />
              Защита от повторной отправки
            </li>
          </ul>
          <button disabled={saving} onClick={() => void createWebhook()}>
            <Webhook />
            {saving ? "Создаём…" : "Создать webhook"}
          </button>
        </div>
      ) : (
        <>
          <div className="webhook-health">
            <span className={webhook.failureCount ? "warning" : "active"}>
              <Activity />
            </span>
            <div>
              <small>СОСТОЯНИЕ КАНАЛА</small>
              <strong>
                {webhook.failureCount ? "Нужна проверка" : "Webhook активен"}
              </strong>
              <p>
                {webhook.lastSuccessAt
                  ? `Последнее событие: ${new Date(webhook.lastSuccessAt).toLocaleString("ru-RU")}`
                  : "Ожидаем первое событие от Poster"}
              </p>
            </div>
            <b>{webhook.status}</b>
          </div>
          {webhookSecret && (
            <div className="webhook-secret">
              <CircleAlert />
              <div>
                <strong>Скопируйте URL сейчас</strong>
                <small>Он содержит секрет и больше не будет показан.</small>
                <code>{webhookSecret.url}</code>
              </div>
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(webhookSecret.url)
                }
              >
                <Copy />
                Копировать
              </button>
            </div>
          )}
          <div className="webhook-events">
            <header>
              <h3>Последние события</h3>
              <span>{deliveries.length}</span>
            </header>
            {deliveries.length === 0 ? (
              <p>
                Событий пока нет. После настройки Poster здесь появятся чеки и
                возвраты.
              </p>
            ) : (
              deliveries.slice(0, 12).map((event) => (
                <article key={event.id}>
                  <span className={event.status}>
                    {event.status === "succeeded" ? (
                      <CheckCircle2 />
                    ) : event.status === "failed" || event.status === "dead" ? (
                      <CircleAlert />
                    ) : (
                      <Clock3 />
                    )}
                  </span>
                  <div>
                    <strong>
                      {event.eventType.replace("transaction.", "")}
                    </strong>
                    <small>
                      {new Date(event.createdAt).toLocaleString("ru-RU")} ·
                      попыток: {event.attempts}
                    </small>
                    {event.lastError && <em>{event.lastError}</em>}
                  </div>
                </article>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
  return (
    <SectionShell
      active="/integrations"
      title="Интеграции"
      subtitle="Подключите кассу и получите аналитику по реальным продажам"
      className="integrations-page-v11"
    >
      <OwnerContext
        label="ЦЕНТР ПОДКЛЮЧЕНИЙ"
        title="Все источники данных в одном месте"
        detail={
          // При провале загрузки connections пуст, и прежняя строка печатала
          // «Подключения: 0 работают» прямо над сообщением о недоступности
          // хаба. Ноль здесь не факт, а отсутствие данных: владелец читал
          // «интеграций нет» там, где верно «неизвестно».
          error
            ? "Не удалось получить список подключений. Сначала повторите загрузку."
            : `Подключения: ${connections.filter((x) => x.lastSyncAt).length} работают. Здесь видно, когда был последний обмен и что требует внимания.`
        }
      />
      {notice && (
        <div
          className={`notice ${notice.ok ? "is-ok" : "is-error"}`}
          role={notice.ok ? "status" : "alert"}
          aria-live={notice.ok ? "polite" : "assertive"}
        >
          {notice.ok ? <CheckCircle2 /> : <CircleAlert />}
          {notice.text}
        </div>
      )}
      {error && (
        <div className="crm-error" role="alert">
          <span>
            <CircleAlert />
            <strong>Integration Hub недоступен</strong>
            <small>{error}</small>
          </span>
          <button onClick={() => void load()}>
            <RefreshCw />
            Повторить
          </button>
        </div>
      )}
      <div
        className="integration-state-guide"
        role="group"
        tabIndex={0}
        aria-label="Состояния интеграций"
      >
        <span className="locked">
          <Ban />
          Недоступно по тарифу
        </span>
        <span className="available">
          <KeyRound />
          Доступно — настройте
        </span>
        <span className="connecting">
          <LoaderCircle />
          Подключается
        </span>
        <span className="connected">
          <CheckCircle2 />
          Работает
        </span>
        <span className="failed">
          <CircleAlert />
          Ошибка — повторить
        </span>
      </div>
      <section className="integration-hero">
        <div>
          <small>INTEGRATION HUB</small>
          <h2>Чеки превращаются в решения</h2>
          <p>
            После подключения Tappix автоматически считает выручку участников,
            средний чек, repeat purchase, LTV и эффективность филиалов.
          </p>
        </div>
        <div>
          <span>
            <strong>{active}</strong>
            <small>подключено</small>
          </span>
          <span>
            <strong>
              {connections.reduce(
                (sum, item) =>
                  sum +
                  (sync[item.id]?.jobs.filter(
                    (job) => job.status === "succeeded",
                  ).length || 0),
                0,
              )}
            </strong>
            <small>задач выполнено</small>
          </span>
        </div>
      </section>
      {connections.length > 0 && (
        <section className="integration-connections">
          <header>
            <div>
              <h2>Ваши подключения</h2>
              <p>Состояние обмена данными и последний импорт.</p>
            </div>
            <button onClick={() => void load()} disabled={loading}>
              <RefreshCw />
              Обновить
            </button>
          </header>
          <div>
            {connections.map((item) => {
              const status = sync[item.id];
              const jobs = status?.jobs || [];
              const failed = jobs.find(
                (job) => job.status === "failed" || job.status === "dead",
              );
              const transactionResult = jobs.find(
                (job) => job.resource === "transactions" && job.result,
              )?.result;
              return (
                <article key={item.id}>
                  <span
                    className="integration-logo"
                    style={
                      {
                        "--provider-color":
                          providers.find((x) => x.code === item.provider)
                            ?.color || "#6352ee",
                      } as React.CSSProperties
                    }
                  >
                    {item.provider.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="integration-connection-main">
                    <header>
                      <div>
                        <h3>{item.name}</h3>
                        <small>
                          {item.provider} ·{" "}
                          {item.externalAccountId || "API token"}
                        </small>
                      </div>
                      <b
                        className={
                          failed
                            ? "failed"
                            : item.lastSyncAt
                              ? "active"
                              : "pending"
                        }
                      >
                        {failed
                          ? "Требует внимания"
                          : item.lastSyncAt
                            ? "Синхронизировано"
                            : "Готово к импорту"}
                      </b>
                    </header>
                    <div className="sync-resources">
                      {["locations", "customers", "transactions"].map(
                        (resource) => {
                          const job = jobs.find(
                            (value) => value.resource === resource,
                          );
                          return (
                            <span
                              className={job?.status || "waiting"}
                              key={resource}
                            >
                              {job?.status === "succeeded" ? (
                                <CheckCircle2 />
                              ) : job?.status === "processing" ? (
                                <LoaderCircle className="spin" />
                              ) : (
                                <Clock3 />
                              )}
                              <i>
                                {resource === "locations"
                                  ? "Филиалы"
                                  : resource === "customers"
                                    ? "Клиенты"
                                    : "Чеки"}
                              </i>
                            </span>
                          );
                        },
                      )}
                    </div>
                    {transactionResult && (
                      <p
                        className={
                          transactionResult.failed
                            ? "integration-error"
                            : "integration-result"
                        }
                      >
                        Получено: {transactionResult.received || 0}
                        {" · "}обработано: {transactionResult.processed || 0}
                        {" · "}создано: {transactionResult.created || 0}
                        {" · "}обновлено: {transactionResult.updated || 0}
                        {" · "}пропущено: {transactionResult.skipped || 0}
                        {" · "}ошибок: {transactionResult.failed || 0}
                      </p>
                    )}
                    {failed && (
                      <p className="integration-error">
                        {failed.lastError ||
                          "Синхронизация завершилась с ошибкой"}
                      </p>
                    )}
                    <footer>
                      <span>
                        {item.lastSyncAt
                          ? `Последний обмен: ${new Date(item.lastSyncAt).toLocaleString("ru-RU")}`
                          : "Импорт ещё не запускался"}
                      </span>
                      <div>
                        <button onClick={() => void openDetail(item.id)}>
                          <Wrench />
                          Настроить
                        </button>
                        <button
                          disabled={syncing === item.id}
                          onClick={() => void startSync(item.id)}
                        >
                          {syncing === item.id ? (
                            <LoaderCircle className="spin" />
                          ) : (
                            <RefreshCw />
                          )}
                          {syncing === item.id
                            ? "Запускаем…"
                            : "Синхронизировать"}
                        </button>
                      </div>
                    </footer>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
      <section className="integration-catalog">
        <header>
          <div>
            <h2>Подключение кассы</h2>
            <p>
              Poster уже работает. Для остальных систем можно оставить заявку —
              мы покажем их готовность честно.
            </p>
          </div>
          <span className="integration-progress">1 из 6 готово</span>
        </header>
        <div>
          {providers.map((provider) => (
            <article
              className={provider.ready ? "ready" : "planned"}
              key={provider.code}
            >
              <span
                className="integration-logo"
                style={
                  { "--provider-color": provider.color } as React.CSSProperties
                }
              >
                {provider.name.slice(0, 1)}
              </span>
              <div>
                <h3>{provider.name}</h3>
                <p>{provider.description}</p>
              </div>
              {provider.ready ? (
                <button onClick={() => setSelected(provider.code)}>
                  Подключить
                  <ArrowRight />
                </button>
              ) : (
                <b>В разработке</b>
              )}
            </article>
          ))}
        </div>
      </section>
      <section className="integration-value">
        <article>
          <Database />
          <div>
            <strong>История за 90 дней</strong>
            <small>Первый импорт сразу наполняет аналитику.</small>
          </div>
        </article>
        <article>
          <ShieldCheck />
          <div>
            <strong>Безопасные credentials</strong>
            <small>Токены хранятся в зашифрованном виде.</small>
          </div>
        </article>
        <article>
          <Webhook />
          <div>
            <strong>Возвраты и новые чеки</strong>
            <small>Webhook и ежедневная reconciliation.</small>
          </div>
        </article>
        <Link href="/analytics">
          <Store />
          <span>
            <strong>Посмотреть POS-аналитику</strong>
            <small>Доступно на тарифе Pro</small>
          </span>
          <ArrowRight />
        </Link>
      </section>
      {selected === "poster" && (
        <div
          className="sheet-bg"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !saving)
              setSelected("");
          }}
        >
          <form
            className="sheet integration-connect-form"
            onSubmit={connectPoster}
          >
            <header>
              <div>
                <small>POSTER</small>
                <h2>Подключить кассу</h2>
                <p>Создайте API-токен в кабинете Poster и вставьте его ниже.</p>
              </div>
              <button
                type="button"
                aria-label="Закрыть"
                disabled={saving}
                onClick={() => setSelected("")}
              >
                <X />
              </button>
            </header>
            <ol>
              <li>
                <span>1</span>Откройте настройки Poster
              </li>
              <li>
                <span>2</span>Скопируйте API access token
              </li>
              <li>
                <span>3</span>Вставьте токен и запустите импорт
              </li>
            </ol>
            <label>
              Название подключения
              <input
                name="name"
                defaultValue="Poster — основная касса"
                required
                autoFocus
              />
            </label>
            <label>
              ID аккаунта <small>необязательно</small>
              <input name="accountId" placeholder="Например, dentline" />
            </label>
            <label>
              Access token
              <input name="token" type="password" autoComplete="off" required />
              <small>Токен будет зашифрован и больше не показывается.</small>
            </label>
            <div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setSelected("")}
              >
                Отмена
              </button>
              <button className="primary-action" disabled={saving}>
                <KeyRound />
                {saving ? "Подключаем…" : "Подключить Poster"}
              </button>
            </div>
          </form>
        </div>
      )}
      {detailId && (
        <div
          className="sheet-bg integration-detail-bg"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !saving)
              setDetailId("");
          }}
        >
          <section
            className={`sheet integration-detail ${detailTab === "realtime" ? "is-realtime" : ""}`}
          >
            <header>
              <div>
                <small>POSTER CONTROL CENTER</small>
                <h2>
                  {connections.find((item) => item.id === detailId)?.name}
                </h2>
                <p>Свяжите филиалы и контролируйте качество данных.</p>
              </div>
              <button
                aria-label="Закрыть"
                disabled={saving}
                onClick={() => setDetailId("")}
              >
                <X />
              </button>
            </header>
            <nav aria-label="Разделы подключения">
              <button
                className={detailTab === "locations" ? "current" : ""}
                onClick={() => setDetailTab("locations")}
              >
                <MapPin />
                Филиалы{" "}
                <span>
                  {mappings.filter((item) => item.status !== "mapped").length}
                </span>
              </button>
              <button
                className={detailTab === "customers" ? "current" : ""}
                onClick={() => setDetailTab("customers")}
              >
                <Users />
                Клиенты{" "}
                <span>
                  {
                    customerLinks.filter(
                      (item) =>
                        item.status === "pending" || item.status === "conflict",
                    ).length
                  }
                </span>
              </button>
              <button
                className={detailTab === "realtime" ? "current" : ""}
                onClick={() => setDetailTab("realtime")}
              >
                <Radio />
                Real-time
              </button>
              <button
                className={detailTab === "history" ? "current" : ""}
                onClick={() => setDetailTab("history")}
              >
                <History />
                Контроль
              </button>
            </nav>
            {detailTab === "realtime" && realtimePanel}
            {detailLoading ? (
              <div className="integration-detail-loading">
                <LoaderCircle className="spin" />
                Загружаем настройки…
              </div>
            ) : detailTab === "locations" ? (
              <div className="mapping-list">
                <div className="mapping-guide">
                  <GitCompareArrows />
                  <div>
                    <strong>Сопоставьте точки Poster с филиалами Tappix</strong>
                    <small>
                      Тогда выручка и клиенты попадут в правильную аналитику
                      филиала.
                    </small>
                  </div>
                </div>
                {mappings.length === 0 ? (
                  <div className="integration-detail-empty">
                    <MapPin />
                    <strong>Точки Poster ещё не импортированы</strong>
                    <span>Сначала запустите синхронизацию филиалов.</span>
                    <button onClick={() => void startSync(detailId)}>
                      Запустить импорт
                    </button>
                  </div>
                ) : (
                  mappings.map((item) => (
                    <label key={item.id}>
                      <span>
                        <strong>{item.externalLocationName}</strong>
                        <small>Poster ID: {item.externalLocationId}</small>
                      </span>
                      <select
                        aria-label={`Филиал для ${item.externalLocationName}`}
                        value={item.branchId || ""}
                        disabled={saving}
                        onChange={(event) =>
                          void mapLocation(item.id, event.target.value)
                        }
                      >
                        <option value="">Не сопоставлен</option>
                        {branches.map((branch) => (
                          <option key={branch.id} value={branch.id}>
                            {branch.name}
                          </option>
                        ))}
                      </select>
                      {item.status === "mapped" ? (
                        <b className="mapped">
                          <CheckCircle2 />
                          Готово
                        </b>
                      ) : (
                        <b>
                          <Clock3 />
                          Нужно выбрать
                        </b>
                      )}
                    </label>
                  ))
                )}
              </div>
            ) : detailTab === "customers" ? (
              <div className="customer-link-panel">
                <div className="mapping-guide">
                  <UserCheck />
                  <div>
                    <strong>Защита от дублей</strong>
                    <small>
                      Записи без телефона требуют решения. Свяжите их с
                      существующим клиентом или исключите из импорта.
                    </small>
                  </div>
                </div>
                {customerLinks.filter(
                  (item) =>
                    item.status === "pending" || item.status === "conflict",
                ).length === 0 ? (
                  <div className="integration-detail-empty">
                    <UserCheck />
                    <strong>Конфликтов нет</strong>
                    <span>Все клиенты Poster корректно связаны с Tappix.</span>
                  </div>
                ) : (
                  customerLinks
                    .filter(
                      (item) =>
                        item.status === "pending" || item.status === "conflict",
                    )
                    .map((item) => (
                      <article className="customer-link-item" key={item.id}>
                        <header>
                          <span>
                            <strong>
                              Клиент Poster #{item.externalCustomerId}
                            </strong>
                            <small>
                              {item.normalizedPhone || "Телефон не указан"} ·{" "}
                              {item.metadata?.reason === "missing_phone"
                                ? "нельзя сопоставить автоматически"
                                : "нужна проверка"}
                            </small>
                          </span>
                          <b>Нужно решение</b>
                        </header>
                        {resolvingLink === item.id ? (
                          <div className="customer-link-search">
                            <label>
                              <Search />
                              <input
                                autoFocus
                                value={customerSearch}
                                onChange={(event) => setCustomerSearch(event.target.value)}
                                placeholder="Имя или телефон клиента"
                              />
                            </label>
                            {customerOptions.map((customer) => (
                              <button
                                key={customer.id}
                                disabled={saving}
                                onClick={() =>
                                  void resolveCustomerLink(item.id, customer.id)
                                }
                              >
                                <span>
                                  <strong>
                                    {customer.firstName} {customer.lastName}
                                  </strong>
                                  <small>{customer.phone}</small>
                                </span>
                                <UserCheck />
                              </button>
                            ))}
                            <button
                              className="cancel-link"
                              onClick={() => setResolvingLink("")}
                            >
                              Отмена
                            </button>
                          </div>
                        ) : (
                          <footer>
                            <button onClick={() => setResolvingLink(item.id)}>
                              <Search />
                              Найти клиента
                            </button>
                            <button
                              className="ignore"
                              disabled={saving}
                              onClick={() =>
                                void resolveCustomerLink(item.id, "", "ignored")
                              }
                            >
                              <Ban />
                              Не импортировать
                            </button>
                          </footer>
                        )}
                      </article>
                    ))
                )}
              </div>
            ) : (
              <div className="reconciliation-panel">
                <div className="reconciliation-summary">
                  <div>
                    <GitCompareArrows />
                    <span>
                      <strong>Автоматическая сверка</strong>
                      <small>
                        Каждый день Tappix сравнивает чеки Poster с локальными
                        данными и восстанавливает пропущенные.
                      </small>
                    </span>
                  </div>
                  <button disabled={saving} onClick={() => void reconcile()}>
                    <RefreshCw />
                    Проверить сейчас
                  </button>
                </div>
                {(sync[detailId]?.jobs || [])
                  .filter(
                    (job) => job.status === "failed" || job.status === "dead",
                  )
                  .slice(0, 3)
                  .map((job) => (
                    <article className="failed-job" key={job.id}>
                      <CircleAlert />
                      <div>
                        <strong>
                          {job.resource === "transactions"
                            ? "Импорт чеков"
                            : job.resource === "customers"
                              ? "Импорт клиентов"
                              : "Импорт филиалов"}
                        </strong>
                        <small>
                          {job.lastError ||
                            "Задача остановлена после нескольких попыток"}
                        </small>
                      </div>
                      <button
                        disabled={saving}
                        onClick={() => void retryJob(job.id)}
                      >
                        Повторить
                      </button>
                    </article>
                  ))}
                <div className="reconciliation-history">
                  <h3>Последние сверки</h3>
                  {reconciliations.length === 0 ? (
                    <p>
                      Сверок ещё не было. Запустите первую проверку вручную.
                    </p>
                  ) : (
                    reconciliations.map((run) => (
                      <article key={run.id}>
                        <span className={run.status}>
                          {run.status === "succeeded" ? (
                            <CheckCircle2 />
                          ) : run.status === "failed" ? (
                            <CircleAlert />
                          ) : (
                            <Clock3 />
                          )}
                        </span>
                        <div>
                          <strong>
                            {new Date(run.createdAt).toLocaleString("ru-RU")}
                          </strong>
                          <small>
                            Poster: {run.providerCount} · Tappix:{" "}
                            {run.localCount} · восстановлено:{" "}
                            {run.repairedCount}
                          </small>
                          {run.lastError && <em>{run.lastError}</em>}
                        </div>
                      </article>
                    ))
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </SectionShell>
  );
}
