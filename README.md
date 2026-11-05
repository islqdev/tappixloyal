# Tappix Loyalty Platform

Multi-tenant SaaS-платформа лояльности: CRM, посещения и бонусы, клиентский кабинет, кампании, аналитика, управление филиалами и сотрудниками, сайты и онлайн-запись, подписки и Super Admin.

> Начинаете работать над проектом вместе? Используйте [полное руководство для команды](docs/TEAM_ONBOARDING.md): установка, архитектура, тестовые аккаунты, разработка, миграции, тесты и Git-процесс.

## Запуск

Для нового локального стенда создайте `.env` по `.env.example`. До первого запуска задайте
`JWT_SECRET` и отдельный `INTEGRATION_ENCRYPTION_KEY`: для каждого ключа независимо
выполните `openssl rand -hex 48`. Не публикуйте результат. Compose не запускается
с пустыми ключами. В существующем стенде не генерируйте их заново при каждом запуске:
замена ключа шифрования требует переноса сохранённых секретов интеграций, а замена
ключа подписи должна сопровождаться отзывом старых сеансов.

```bash
npm ci
docker compose up -d --build
npm run db:migrate
```

Бизнес-панель: `http://localhost:8088`. API: `http://localhost:8080/api/v1`. Тестовая почта: `http://localhost:8025`.

POS-интеграции временно выключены по умолчанию: каталог скрыт, API не принимает новые подключения и не запускает импорт Poster. Данные подключений сохраняются. Для повторного включения задайте `NEXT_PUBLIC_POS_INTEGRATIONS_ENABLED=true` при сборке веба и `TAPPIX_POS_INTEGRATIONS_ENABLED=true` для API; включайте оба флага вместе.

Перед внешним развёртыванием скопируйте `.env.example` в `.env`, установите `APP_ENV=production`, `OTP_DEV_MODE=false`, задайте уникальные `POSTGRES_PASSWORD`, `JWT_SECRET`, `METRICS_TOKEN`, SMTP с TLS, WhatsApp credentials и публичный HTTPS `APP_URL`. API завершит запуск с понятной ошибкой, если production-конфигурация небезопасна. Файл `.env` не попадает в репозиторий.

Для разработки только frontend используйте `npm run dev` и откройте `http://localhost:3000`.

## Проверки

```bash
npm run test:api
npm run lint
npm run build
npm run test:integration
```

Команда `npm test` последовательно запускает все проверки; для интеграционного этапа Docker-стек должен быть запущен и миграции применены. Workflow `.github/workflows/ci.yml` запускается для pull request и push в `main`/`chore/predeploy-*`. Действия, расходующие минуты Actions, требуют разрешения Армата согласно [правилу репозитория](AGENTS.md).

Сводная версия и локальные проверки: [кандидат релиза от 5 ноября](docs/releases/prelaunch-2026-11-05.md).

Производительность: [проверка 31 пункта](docs/performance-checklist-31-2026-11-05.md),
[замеры JS/CSS и обновлённого QA](docs/performance-route-assets-2026-11-05.md),
[слабый телефон и медленная сеть](docs/performance-weak-device-2026-11-05.md).
Повторяемый сценарий: `npm run test:performance:weak-device`; для авторизованных
страниц используйте отдельного тестового владельца через `E2E_OWNER_EMAIL` и
`E2E_OWNER_PASSWORD`. Не направляйте тест на рабочие данные клиентов.

Резервная копия PostgreSQL создаётся командой `npm run db:backup` в каталоге `backups/`; рядом сохраняется SHA-256. Проверка реального восстановления в изолированную временную базу: `npm run db:verify-backup -- /exact/path/backup.sql.gz`. Восстановление основной базы требует явного подтверждения: `CONFIRM_RESTORE=tappix sh infrastructure/scripts/restore-postgres.sh /exact/path/backup.sql.gz`.

Prometheus-метрики доступны на `/metrics`; если задан `METRICS_TOKEN`, scraper передаёт `Authorization: Bearer <token>`. API пишет структурированные события с request/tenant/actor identifiers без OTP, телефонов и credentials.

## Структура

- `apps/business` — Next.js бизнес-панель владельца и сотрудников.
- `apps/api` — Go API и SQL-миграции PostgreSQL.
- `docs` — OpenAPI и проектная документация.
- `infrastructure` — Nginx и интеграционные тесты.
- `docker-compose.yml` — полный локальный стек: web, API, PostgreSQL, Redis и Mailpit.
