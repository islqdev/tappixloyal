# Задачи Tappix

## Platform operations 2026-10-01
- [x] Company attention/detail, campaign observations, reasoned audit and isolated
  launch QA: tracked in [platform operations](platform-operations-2026-10-01.md).

Статус по SPEC-analytics и audit 2026-09-30. Не выполненные пункты не являются
работающими возможностями. Команды integration/e2e запускать только на isolated QA.

- [x] Убрать невидимые POS-запросы и повторные metadata-запросы аналитики.
- [x] Независимая загрузка primary/outcomes, защита от старого ответа.
- [x] Исправить SQL totals и проверить два филиала на PostgreSQL.
- [x] Production Secure cookies независимо от ошибочной env-настройки.
- [x] Убрать переполнение сравнительных подписей на 320 px.

## Release blockers

- [x] R1. Снять устаревший rebase с сохранением изменений, создать отдельный candidate.
  `rebase --quit`, индекс неизменен, main сохранён; релизная ветка
  `release/auth-analytics-20260930` отделена от исходной рабочей папки.
  Acceptance: сохранены все пользовательские изменения, нет unmerged paths/rebase.
  Verify: `git status`, `git diff --check`, сравнение patch с исходной копией.
  Files: история Git; зависимости: нет. Никакого force-push без отдельного решения.
- [x] R2. Отдельно обновить Next/eslint-config-next и sharp override по advisory.
  Acceptance: нет reachable critical/high, image optimization и proxy работают.
  Verify: `npm audit`, `npm run test:unit`, `npm run lint`, `npm run build`, `npm run test:e2e`.
  Files: root package.json/lock, apps/business/package.json; зависит от R1.
- [x] R3. Спроектировать немедленный отзыв access и обновление действительных прав.
  Acceptance: согласован способ session ID/auth-version и переход старых сессий.
  Verify: ADR + тестовый контракт logout/reset/block/membership downgrade.
  Files: новый ADR, auth regression tests; зависит от R1.
- [x] R4. Реализовать атомарное потребление refresh/reset после R3.
  Acceptance: ровно один успех из конкурентных запросов; нет продления отозванной роли.
  Verify: `go test -race -count=1 ./internal/httpapi` с isolated Redis/PostgreSQL.
  Files: auth.go, password_recovery.go, auth integration tests; зависит от R3.
- [x] R5. Реализовать access-revocation по принятому контракту.
  Acceptance: старый access отвергается сразу после logout/reset/revoke; все аудитории.
  Verify: integration и browser-тест параллельных запросов после истечения access.
  Files: auth.go, password_recovery.go, security.go, lib/api.ts, auth regression tests;
  при превышении объёма разделить на совместимое расширение и включение проверки.
- [ ] R6. Унифицировать SMTP восстановления/приглашений.
  Код и loopback AUTH/TLS/timeout-тесты готовы; внешний получатель не проверен.
  Acceptance: общий transport с AUTH/TLS/timeout, generic anonymous responses.
  Verify: тестовый SMTP требует AUTH, отказ/timeout, Mailpit и один внешний тест.
  Files: password_recovery.go, company_provisioning.go, smtp tests; зависит от R1.
- [x] R7. Fail-closed rate limiting для чувствительных маршрутов.
  Acceptance: при отказе Redis login/OTP/reset не продолжают обработку.
  Verify: отказ Redis в isolated security tests; production limits неизменны.
  Files: rate_limit.go, rate_limit_test.go; зависит от R3.

- [x] R8. Очередь для forgot-password без account/SMTP-зависимого HTTP-пути.
  Acceptance: время публичного ответа не зависит от ожидания SMTP; одинаковое
  поведение для неизвестного и существующего email, ограниченная очередь и retry.
  Verify: delayed/failing SMTP, queue failure, одинаковый HTTP-контракт.
  Зашифрованная bounded Redis-очередь, lease/TTL/retry, concurrent workers,
  restart/shutdown проверены race-тестами. HTTP -> Mailpit -> reset -> replay410
  -> login прошёл на QA. Внешний SMTP остаётся отдельным R6 gate.

## Analytics: согласовано и реализовано

- [x] A1. Golden fixtures и единый календарный range.
  Acceptance: timezone/DST/custom range, previous period, чужой branch и нулевая база.
  Verify: `go test -count=1 ./internal/httpapi` с isolated TEST_DATABASE_URL.
  Files: insights.go, analytics_range_test.go, analytics_totals_test.go; зависит от spec approval.
- [x] A2. Summary API с KPI/series одной области и явным scope.
  Acceptance: сумма ряда=visits, no_data не error, permission на сервере.
  Verify: fixture assertions, OpenAPI contract, EXPLAIN на 100k visits.
  Files: analytics_summary.go, analytics_summary_test.go, api.go, docs/openapi.yaml;
  зависит от A1.
- [x] A3. Вкладка «Сводка»: четыре KPI, динамика, одно действие.
  Acceptance: выводы используют только контракт, skeleton/error/retry/empty,
  period и branch в URL, stale requests не заменяют результат.
  Verify: unit + Playwright desktop/320/375/430, обе темы, keyboard/zoom.
  Files: analytics-page.tsx, analytics-page.test.tsx, analytics-page.module.css,
  tests/e2e/analytics-loading.spec.ts; зависит от A2.
- [x] A4. Детальные вкладки без скрытых запросов.
  Acceptance: клиенты/бонусы/продажи загружаются по выбору, POS не обязателен;
  selected branch не смешивается с company-wide метриками без подписи.
  Verify: network assertions, 403, provider unavailable, переход в сегмент клиентов.
  Files: отдельные analytics detail components/tests и соответствующие Go handlers;
  разбить на PR по вкладке, каждый до пяти файлов; зависит от A3.
- [ ] A5. Консолидация CSS только после baseline обеих тем.
  Новый модуль использует CSS Modules; глобальные legacy-импорты других экранов
  не удалялись. Это отдельная безопасная миграция, не блокер нового summary.
  Acceptance: меньше CSS transfer, все состояния и размеры сохранены.
  Verify: CSS coverage + screenshots before/after + cascade guard.
  Files: layout.tsx и стили одного маршрута за PR; зависит от A3.

## Launch gate

- [ ] Подписать release record с SHA/digests, backup restore, доставкой и rollback.
  Acceptance: все blockers закрыты, владелец согласовал пилот и контакты поддержки.
  Verify: checklist `docs/release-readiness-2026-09-30.md` и stage-4 runbook.
  Files: release record и конфигурация сервера (секреты вне Git); зависит от R1-R7.
