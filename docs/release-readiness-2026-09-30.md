# Tappix: готовность к публичному пилоту

Дата проверки: 2026-09-30. **Исправления кода проверены на QA; публичный production
ещё не разрешён операционными gates ниже.** Это не отчёт о выполненном deployment.

## Повторная проверка после исправлений

- Сессии: стабильный sid, проверка актуальных прав и версии пароля, атомарные
  refresh/reset, немедленный отзыв access и fail-closed Redis limiter.
- Общий SMTP transport для reset/invites. Браузер разделяет временный сбой и
  истёкшую сессию; после 401 изменение данных не отправляется автоматически повторно.
- Forgot-password использует зашифрованную ограниченную Redis-очередь: lookup
  аккаунта и доставка вне HTTP-handler, bounded retry/lease/TTL и одноразовый reset.
- Новая аналитика: summary/audience/sales-summary, единый календарный snapshot,
  вкладки, period/branch в URL, chart/table и отдельные состояния ошибок.
- Next 16.3.7, sharp 0.35.4, Vitest 4.1.11/Vite 8.2.1, Go 1.26.8 и x/crypto 0.56.0.
  Подробности и источники: [dependency record](dependency-update-2026-09-30.md).

Только изолированный проект `tappixpr20260928`: [QA login](http://localhost:19088/login),
[analytics](http://localhost:19088/analytics). Рабочие 8088/18088 не обновлялись,
новых миграций нет. Старые сессии после такого обновления требуют входа заново,
включая клиентские; до rollout проверить восстановление клиентов без Telegram/email.

| Проверка новой реализации | Фактический результат |
|---|---|
| Go 1.26.8 full race suite | PASS, PostgreSQL/Redis + отдельная свежая email DB, после crypto update |
| govulncheck v1.8.0 | 0 reachable, 0 affected imported packages; 1 module-only advisory в неиспользуемом openpgp без исправленной версии |
| npm audit | 0 vulnerabilities в полном графе |
| Чистый npm ci | PASS в QA worktree; lockfile не требует force/legacy-peer-deps |
| Vitest / TypeScript | 158/158 в 24 файлах; production TypeScript build PASS |
| ESLint / design guards | 0 ошибок; 5 предупреждений нового Next-правила о full-page auth redirects. Tokens/cascade PASS, проверки не отключались |
| Production API/web images | PASS, обе сборки; пересобраны только QA-контейнеры |
| API integration / security | PASS, включая deterministic analytics totals |
| Backup + isolated restore | PASS: 79 таблиц и критические row counts, только QA PostgreSQL |
| Real browser happy path | 15/15, desktop + 320/375/390/430, без mock API |
| Analytics mock-browser regression | 28/28 на 1440/320/375/430, обе темы, keyboard и 200% reflow |
| Финальный полный Playwright | 111 passed, 4 skipped, 5.5 минуты на окончательной сборке; desktop/320/375/390/430. Skips: существующие мобильные повторы desktop-only email/staff-сценария, не отключённые проверки новой реализации |
| gofmt / git diff --check / YAML | PASS; CI/OpenAPI разбираются, новые пути присутствуют |
| Аналитика, локальная загрузка | 5 API-запросов включая shell; KPI 128–147 мс в 6 прогонах, page errors 0; без network/CPU throttling, не VPS SLA |

Повторное code review закрыло найденные P2: нет автоматического повторения
изменяющего запроса после смены cookies; сбой refresh/сети карты показывает
повтор загрузки, а не форму входа. Unit-тесты сначала воспроизвели обе ошибки.

Дополнительная проверка очереди: новая API production-сборка и HTTP-сценарий
forgot -> Mailpit -> reset -> replay 410 -> login прошли на изолированном QA.
В релизной копии повторно прошли 158 unit-тестов, build, tokens/cascade и lint
(0 ошибок, те же 5 предупреждений). После очереди повторно прошёл полный
Playwright: 111 passed, 4 прежних skipped, 5.6 минуты; также full Go race,
integration/security. GitHub CI на новом candidate ещё не запускался.

Bot API принял одно согласованное техническое сообщение в проверенный личный
чат. Это не проверка полного bot card/browser exchange новой сборки и не
подтверждение прочтения. Внешний SMTP отсутствует, физические NFC/QR и VPS не
проверены. [Запись проверки и сохранения Git](release-verification-2026-09-30.md).

## Что подготовлено

- Исправлены загрузка аналитики, устаревшие ответы при смене периода, SQL totals,
  production Secure cookies, mobile overflow и отображение ошибок без галочки успеха.
- `.env.production.example`: ожидаемая миграция 52, Secure cookies, группа Telegram
  webhook. Секреты не заполнены, schema migration не добавлялась и не запускалась
  на рабочей базе.
- [Auth review](security-auth-review-2026-09-30.md),
  [performance audit](performance-audit-2026-09-30.md),
  [analytics spec](../SPEC-analytics.md), [ADR](decisions/0001-analytics-query-boundary.md),
  [план](../tasks/plan.md) и [задачи](../tasks/todo.md).

## Блокирующие условия

| Gate | Состояние | Что необходимо |
|---|---|---|
| Release source | LOCAL CANDIDATE | Старый rebase снят через quit с сохранением индекса и файлов. Исходный main сохранён. Отдельная ветка release/auth-analytics-20260930 включает GitHub main 5fd3440; source-коммиты a110f03, 9eab593, c2c6d85. Remote CI на этой ветке ещё не запускался. |
| Auth/session safety | CODE VERIFIED | Атомарность, отзыв и актуальные права покрыты race/integration. Перед rollout: повторный вход старых клиентов, Redis durability/failover по ADR 0002. |
| Dependency security | FIXED / RESIDUAL DOCUMENTED | npm audit 0; Go reachable/imported 0. Не импортировать advisory-affected openpgp. Container OS scan отдельно не выполнялся. |
| Email recovery | CODE VERIFIED / SMTP NOT CONFIGURED | Общий transport и очередь, Mailpit HTTP reset/replay проверены. Реальный SMTP и внешний получатель не проверены. Redis persistence/no-eviction обязательны. |
| Analytics correctness | IMPLEMENTED | Новые summary/audience/sales reports и единые периоды реализованы; legacy endpoints сохранены для совместимости. |
| Infrastructure | NOT VERIFIED | Реальный сервер, HTTPS/DNS, private PostgreSQL/Redis, least-privilege DB role, внешние backup и restore drill. |
| Telegram | TRANSPORT CHECKED / ROLLOUT PENDING | Bot API принял сообщение в личный чат. Нужны новый токен вместо раскрытого, единственный worker/webhook и проверка bot card/browser exchange новой сборки на сервере. |
| Rollback | NOT VERIFIED на будущем сервере | Предыдущие immutable digests доступны, совместимость схемы доказана, rollback выполнен на staging. |

## История: проверки до новой реализации

| Проверка | Результат |
|---|---|
| Vitest | 131/131, 23 файла |
| Go `go test -count=1 ./...` | PASS с isolated TEST_DATABASE_URL/Redis; затем TestCustomerEmailIntegration отдельно PASS в свежей выделенной БД |
| Новый Go regression | SQL: итоги=ряд для all branches и одного branch; Secure cookies для всех аудиторий |
| Production Docker build API/web | PASS, Next TypeScript build также PASS |
| ESLint | PASS |
| Tokens / cascade / diff check | PASS; старый CSS-долг сохранён, не скрыт |
| API integration | PASS после штатной подготовки fixtures |
| Штатный security script | PASS после integration fixtures; первый запуск завершился 401 из-за отсутствующей ожидаемой staff fixture |
| Новый Playwright analytics test | 5/5: 1440, 320, 375, 390, 430; после последней CSS-правки, включая проверку скрытого обрезания содержимого |
| Полный Playwright | 81 passed, 4 skipped, 5.2 минуты; до последней точечной CSS-правки. Skipped: предусмотренные мобильные повторы desktop-only email/staff-сценария |
| `npm audit --omit=dev` / `npm audit` | FAIL: 2 runtime / 6 всего затронутых пакетов |
| Реальная почта, Telegram, физический QR/NFC, production restore | В этой работе не проверялись |

Измерения выполнены на отдельном `tappixpr20260928`, loopback 19088. Рабочие
8088/18088 не обновлялись. Первый mobile-320 browser regression обнаружил overflow
и был исправлен. Последующая визуальная проверка выявила обрезание внутри grid,
скрытое через overflow:hidden: усиленный тест сначала воспроизвёл 37 px переполнения,
затем прошёл после ограничения grid-track через minmax(0, 1fr).
Одновременный perf-прогон исчерпал login rate limit для первого
mobile-430 запуска; повторный отдельный прогон прошёл без ослабления лимитов.

## Порядок выпуска после закрытия blockers

1. Зафиксировать чистый candidate SHA и список изменений. Прогнать весь CI на нём,
   не переносить зелёные статусы со старого SHA. Проверить public secrets и Git history.
2. Собрать Linux production API/web, записать image digests и предыдущие digests.
   Не использовать dev compose с открытыми БД/Mailpit и не публиковать next dev.
3. Проверить значения `.env.production` и права 0600; hostname/WEB_ORIGIN/APP_URL
   совпадают. PostgreSQL TLS, Redis private + пароль. Проверить DB role/BYPASSRLS.
4. До `deploy-production.sh` сделать backup + restore в отдельную БД и записать
   результат. Скрипт запускает миграции до контейнеров и сам наличие проверенного
   backup не гарантирует. Получить одобрение плана миграции/отката.
5. Выполнить [stage-4 runbook](stage-4-production-runbook.md) на staging, используя
   стандартный `.env.production`. Установить webhook и обновить внешние URL, не
   копировать локальную базу или токены с Mac.
6. Smoke: регистрация, повторный браузерный вход, QR lookup сотрудником, визит,
   награда, разные tenants/roles, logout/revoke, подтверждённый email, bot card.
   Внешняя отправка только на согласованного тестового получателя.
7. Ограниченный пилот с одним согласованным бизнесом; проверить error rate,
   p95 API, DB connections, worker lag и доставки. Ответственный оператор и способ
   поддержки должны быть известны до приглашения клиентов.
8. При ошибках auth/tenant, потере данных или отказе основного сценария остановить
   расширение пилота. Откатить приложение на сохранённые digests по runbook;
   destructive down migrations не выполнять автоматически.

## Обязательная запись релиза

SHA; API/web digests; время UTC; max schema_migrations; backup ID/время; результат
restore; секреты только как ссылки на хранилище; HTTPS health; проверенные реальные
доставки (без кодов и адресов в публичном отчёте); оператор; rollback digests.
Пустое поле означает «не проверено», а не «готово».
