# Измерение загрузки Tappix

Дата: 2026-09-30. Исходный замер: изолированный production build, Next 16.2.12, Chromium,
localhost:19088, один seeded tenant, fresh browser context на каждый прогон.
По три прогона desktop 1440 и mobile viewport 375. Без throttling CPU/сети;
это не физический телефон, не полевые Core Web Vitals и не тест ёмкости VPS.

## Новая реализация analytics

После согласования SPEC реализованы read-only summary/audience/sales-summary
и интерфейс вкладок. Период и timezone вычисляются один раз; KPI и дневной ряд
читаются из одного repeatable-read snapshot. Контракт не использует старый
дневной цикл коррелированных запросов insights для нового экрана.

На отдельной PostgreSQL fixture: 100 000 посещений, 10 одновременных readers,
100 измерений, p95 **176 мс** для summary read-model/транзакции. Это **не** полный
HTTP/API или браузерный p95 и не обещание такой скорости на будущем VPS.
Повторение: `ANALYTICS_PERF=1 go test -count=1 -v ./internal/httpapi -run '^TestSummaryPerformance$'`
из `apps/api` с isolated `TEST_DATABASE_URL`. EXPLAIN входит в вывод теста.

Финальный браузерный замер, Next 16.3.7, настоящий QA API, шесть новых контекстов:

| Показатель | Новая реализация |
|---|---|
| Desktop 1440, мс до KPI | 146 / 141 / 131 |
| Mobile viewport 375, мс до KPI | 147 / 140 / 128 |
| Запросы при открытии, включая shell | 5: workspaces, auth/me, compatibility, branches, summary |
| CSS после распаковки / transfer | 462955 / 83973 байт |
| CSS used, desktop / mobile | 33119–33466 / 38028–38463 байт |
| Page errors / horizontal overflow | 0 / нет во всех шести прогонах |

Сокращение запросов (9 -> 7 -> 5) подтверждено; ускорение в процентах по этим коротким
локальным прогонам не заявляется. CSS transfer немного вырос: новый экран использует
CSS Modules, но глобальные стили других маршрутов не удалялись. Консолидация остаётся
отдельным долгом. Замеры следующего раздела относятся к предыдущей реализации.

## Результаты

Время: от `page.goto('/analytics')` до появления `.insight-metrics`.

| Показатель | До | После |
|---|---|---|
| Desktop, мс (три прогона) | 272 / 135 / 128 | 237 / 127 / 125 |
| Mobile viewport, мс | 133 / 133 / 130 | 119 / 118 / 124 |
| API-запросы первичного открытия, включая shell | 9 | 7 |
| Запросы при смене периода, без филиалов, tier=pro, POS выключен | 6 | 2 |
| Дневной ряд / итог посещений fixture | 1 / 0 | 1 / 1 |

Разница времени мала и может зависеть от прогрева/шума. Подтверждённое улучшение:
удалены два невидимых отчёта, метаданные не запрашиваются повторно при фильтрации,
основные KPI не ждут outcomes. Тест с удерживаемым outcomes подтверждает
независимость; ускорение в процентах для реального пользователя не заявляется.

## Причины и следующий шаг

1. **Исправлено:** `analytics-page.tsx` объединял основную аналитику,
   подписку, филиалы и outcomes в один Promise.all. Медленный/ошибочный outcomes
   блокировал весь результат. Теперь отдельные состояния/ошибки и AbortController.
2. **Исправлено:** финансовые `/analytics/business` и `/bonus-liability` вызывались
   при скрытом POS и даже на tier=growth, где компонент их не показывал.
   Запросы остались для tier=pro при включённом POS.
3. **Измеренный долг:** 448631 байт CSS после распаковки, около 81185 байт transfer
   с HTTP overhead. В первом состоянии использовалось 45672 (desktop) /
   51720 (mobile) байт. Остальные правила не обязательно мёртвые: другие страницы,
   темы и открытые диалоги тоже нуждаются в стилях. Root layout импортирует
   около 60 CSS-файлов. Следующий отдельный шаг: CSS Modules/route layouts с
   визуальным сравнением обеих тем, не массовое удаление по coverage.
4. **Гипотеза для масштаба:** `insights.go` строит ряд коррелированными подзапросами
   по каждому дню и приводит created_at к date. Нужен EXPLAIN ANALYZE на
   репрезентативных объёмах; на маленькой fixture это не доказанный bottleneck.
   Предпочесть один bounded aggregate, индекс менять только по query plan.
5. **Отдельный дефект данных:** totals SQL содержал лишние скобки, ошибка Scan
   игнорировалась. Исправлен синтаксис и добавлен error response вместо ложных
   нулей. Остальные различия периода/timezone/scope перечислены в SPEC-analytics.
6. **Не измерено:** публичный tunnel/VPS latency, cold containers, тяжёлые реальные
   tenants. Медленный next dev нельзя сравнивать с production build.

## Повторение

Собрать production web/API в отдельном Compose project с тестовой БД. Не направлять
integration/e2e на рабочие 8088/18088. В Playwright использовать одинаковую
fixture, fresh context, три прогона каждой ширины, фиксировать запросы и CSS
coverage. Сначала baseline, затем ровно одну оптимизацию.

Повторяемый harness (тестовые E2E_OWNER_EMAIL/E2E_OWNER_PASSWORD уже заданы в env):

```sh
E2E_BASE_URL=http://127.0.0.1:19088 PERF_OUTPUT=/private/tmp/tappix-perf.json \
  node tests/performance/analytics-load.cjs
```

Не запускать одновременно с login-heavy E2E: оба используют общий IP rate limit.

Автоматические регрессии: `components/analytics-page.test.tsx`,
`tests/e2e/analytics-loading.spec.ts`, `analytics_totals_test.go`.
Общие данные, баланс и права не кешируются между пользователями.
