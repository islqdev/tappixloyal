# Tappix: принятые архитектурные решения

## Текущее состояние (2026-09-30)

Модульный монолит: Next.js (`apps/business`) -> same-origin reverse proxy ->
Go HTTP API (`apps/api/internal/httpapi`) -> PostgreSQL и Redis. Workers выполняют
рассылки/интеграции; внешние SMTP/Telegram требуют отдельной настройки.
Браузерная карта и кабинеты используют отдельные аудитории сессий.

Проверка перед релизом: [auth review](security-auth-review-2026-09-30.md),
[release checklist](release-readiness-2026-09-30.md).
Реализованная граница аналитики: [ADR 0001](decisions/0001-analytics-query-boundary.md).
Контракт сессий и переход старых токенов: [ADR 0002](decisions/0002-session-revocation.md).

Аналитика использует read-only repeatable-read snapshot, единый календарный период
в timezone компании и явный branch/company scope. Summary отделён от лениво
загружаемых audience/sales reports; общих кешей персональных данных нет.

Access JWT содержит стабильный sid. API проверяет Redis-сессию и актуальную
identity в PostgreSQL. Redis для авторизации обязателен: ошибка даёт 503, а не
обход проверки. Состояние отзыва нужно учитывать при backup/failover Redis.

## Границы MVP

Первый рабочий поток: владелец компании входит в систему → находит клиента → добавляет посещение → в одной транзакции создаются посещение и запись бонусного ledger → обновляется баланс → действие попадает в аудит.

## Multi-tenancy

`company_id` задаёт область бизнес-данных. В просмотренных обработчиках:

1. tenant берётся только из проверенного access token, а не из query/body;
2. большинство handlers напрямую выполняют параметризованные pgx-запросы с tenant;
3. миграции содержат RLS policies с `app.company_id`, но это не доказательство
   действующей дополнительной защиты: перед релизом проверить runtime DB role,
   BYPASSRLS/owner и установку tenant scope для каждого connection/transaction.

Super Admin работает через отдельные системные use cases и не отключает tenant-фильтры в обычных company endpoints.

## Loyalty

`bonus_ledger` неизменяемый. `customers.total_points` — быстрая read-модель, обновляемая в той же транзакции. Повторная отправка защищена `idempotency_key`. Правила хранят условия и действия в JSONB, поэтому welcome bonus, visit bonus и birthday bonus не требуют изменения схемы.

## Исторический план

Ниже первоначальные этапы, не текущий список недостающих возможностей. JWT,
refresh и pgx уже реализованы; ограничения текущей модели указаны в auth review.

1. Подключение `pgx` и транзакционного tenant scope.
2. JWT access token + refresh rotation в Redis.
3. Customer repository/service/handler.
4. Visit service с блокировкой клиента `FOR UPDATE`.
5. OpenAPI и интеграционные тесты на утечку данных между tenant A/B.
