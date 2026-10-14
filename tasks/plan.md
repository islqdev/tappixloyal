# План: аудит релиза и модуль analytics

2026-09-30. Предложенный порядок, не разрешение на публичный deploy.
Спецификация analytics и ADR 0001 согласованы пользователем и реализованы.
Непрошедшие security/release gates не обходить ради зелёного CI.

## Уже сделано

- Измерена production-сборка на изолированном стенде.
- Исправлены лишние запросы, гонка фильтров, блокировка основного отчёта outcomes,
  ложные нули из-за синтаксиса SQL, Secure cookies и переполнение 320 px.
- Добавлены regression tests; сохранены данные, UI карты и рабочие контейнеры.
  Перед снятием старого rebase сохранены bundle, индекс и исходные файлы;
  релизная ветка подготовлена отдельно, исходный main не переписан.
- Подготовлены auth review, performance report, release checklist и analytics spec.
- Реализованы отзываемые сессии, атомарные refresh/reset, fail-closed limiter,
  общий SMTP transport и обновления зависимостей.
- Реализованы summary/audience/sales-summary и новый интерфейс аналитики с
  отдельными состояниями, явными областями данных и доступной таблицей графика.
- Интеграционные/security сценарии новой версии прошли на отдельном QA-стенде.
- Forgot-password переведён на bounded encrypted queue без account/SMTP работы
  в HTTP-handler; race и HTTP reset/replay через Mailpit прошли. Реальный SMTP
  не настроен. Telegram принял одно техническое сообщение, rollout ещё не выполнен.

## Порядок

1. Получить чистый release candidate без незавершённого rebase; сохранить текущие
   staged/unstaged изменения, не делать автоматический reset/abort.
2. Security dependency upgrade и сессии в отдельных PR. Независимая работа:
   SMTP transport consistency и operational preflight. Не смешивать это с новым UI.
3. Утвердить словарь метрик/филиальный scope и ADR. Создать golden dataset.
4. Реализовать summary по единому range, затем интерфейс вкладок на том же контракте.
5. Изолированные integration/security/e2e + production images + backup restore.
6. Staging с реальными тестовыми получателями, затем ограниченный пилот. Откат
   приложения только на проверенные digests; schema rollback не автоматизировать.

Критический путь: чистая база -> auth/dependency fixes -> regression -> staging.
Analytics path: утверждённая spec -> golden fixtures -> summary -> UI -> QA.
Не объявлять новую аналитику готовой до исправления range/branch расхождений.

Дополнение 2026-10-01: отдельный scope платформенной панели и распределение
агентов в [platform operations](platform-operations-2026-10-01.md).

## Оценка и риски

Каждый пункт todo должен быть отдельным проверяемым PR, обычно до пяти файлов.
Сессии затрагивают все аудитории: сначала короткий ADR и тесты, затем расширение
контракта с совместимостью. Оценку сроков давать после согласования session
revocation и словаря метрик, а не по числу новых компонентов.
