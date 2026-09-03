#!/usr/bin/env node
// Ловит класс дефектов, из-за которого текст пропадает с экрана.
//
// Повод. В боковом меню при наведении пункт становился невидимым: apple-core
// объявлял в `:hover` только фон, а цвет продолжал приходить из
// `.product-sidebar nav a:hover{color:#f4f1e9}` в premium-v12 — почти белого,
// рассчитанного на тёмную панель прошлого поколения. Получалось 1.09:1.
// Рядом жил второй случай той же природы: `.product-sidebar nav a.current`
// с `!important` красил активный пункт в бежевый #f0e7d7 вытесненной палитры.
//
// Ни то, ни другое не видела ни одна проверка. check-design-tokens.js
// запрещает вытесненные акценты поимённо, и #f0e7d7 в том списке нет; axe
// проверяет живые страницы, но не состояния — навести курсор он не умеет.
//
// Проверки ниже описаны шире, чем те две правки: они ловят не конкретные
// селекторы, а саму форму дефекта.
//
//   1. Правило состояния (:hover, :focus, .current, [aria-checked]) задаёт фон
//      и не задаёт цвет. Цвет тогда приходит из другого правила, написанного
//      под другой фон, и держится случайно.
//   2. Цвет записан литералом мимо tokens.css.
//   4. Декоративный градиент. MASTER.md запрещает их в Product principles, а
//      раздел Accent разрешает ровно три места: активный пункт навигации,
//      основной CTA и заливку графика — все через var(--accent-gradient).
//      Этот класс проверки выше не видели по двум причинам сразу: проверка
//      литералов ищет hex, а градиенты чаще заданы rgba(), и смотрит на цвет,
//      а не на background-image. Из-за этого тёплая золотистая вуаль
//      (rgba(198,155,92,.12)) год лежала на .product-main, то есть на рабочей
//      области КАЖДОГО экрана, и её не заметил ни один прогон.
//
//   3. Кегль ниже 12px. MASTER.md, Typography: «helper: не меньше 12px».
//      В таблицах проекта таких объявлений было 252, вплоть до 8px, и часть из
//      них доходила до экрана: заголовки колонок 10px, бейджи 10px,
//      надзаголовки 9px. Мелкий кегль — одна из причин, по которой интерфейс
//      читается дёшево, и вернуть его обратно ничего не мешало.
//
// Обе работают храповиком: то, что уже есть, зафиксировано в
// design-cascade-debt.json и не валит CI. Любое новое — валит. Починили —
// удалите из файла, и вернуть уже не получится.

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const APP = path.join(ROOT, "apps/business/app");
const DEBT_FILE = path.join(__dirname, "design-cascade-debt.json");
const TOKENS = "tokens.css";

// MASTER.md, Typography: helper не меньше 12px. Меньшие значения ловятся все,
// включая дробные (11.5px) и нулевые — font-size:0 используется как приём
// «спрятать текстовый узел», и он тоже делает текст недоступным глазу.
const MIN_FONT_PX = 12;

// Градиент разрешён только через токен: так его нельзя поставить «почти такой
// же» рукой, и все три разрешённых места остаются одним значением.
// Первая версия требовала буквально var(--accent-gradient) и морозила верный
// код: заливке столбцов графика нужен другой угол, у основного CTA есть
// hover-вариант, а мерцание скелета — индикатор загрузки, а не украшение.
// Правило переписано по сути запрета: декоративный шум приносят цвета МИМО
// палитры. Градиент, целиком собранный из токенов, проверку проходит.
//
// В долге есть законные записи, и снимать их не нужно: образцы стилей карты и
// предпросмотр в «Студии дизайна карты» на /settings — это СОДЕРЖИМОЕ продукта,
// а не оформление интерфейса. Владелец выбирает, как будет выглядеть карта
// гостя; образец, который не может показать свой градиент, перестаёт быть
// образцом. Живой замер по всем экранам показал, что из 50 записей долга до
// экрана доходят только они и сам акцентный градиент.
const OFF_TOKEN_IN_GRADIENT = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i;

const STATE =
  /(:hover|:focus|:focus-visible|:focus-within|:active|:checked|\.current|\.is-current|\.is-active|\.is-selected|\.is-done|\.selected|\.active|\[aria-checked="true"\]|\[aria-selected="true"\]|\[aria-current)/;

// Литералы, которые не обязаны быть токеном: чистый белый и чистый чёрный —
// это не оттенки палитры, а границы диапазона, и они осмысленно стоят на
// заливках акцентом. transparent и currentColor цветом палитры не являются.
const NEUTRAL = new Set(["#fff", "#ffffff", "#000", "#000000"]);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === ".next" ? [] : walk(full);
    return entry.name.endsWith(".css") ? [full] : [];
  });
}

// Значения из tokens.css — единственные разрешённые литералы.
const tokenValues = new Set();
for (const [, value] of fs
  .readFileSync(path.join(APP, TOKENS), "utf8")
  .matchAll(/--[a-z0-9-]+\s*:\s*([^;}]+)/gi)) {
  for (const hex of value.matchAll(/#[0-9a-f]{3,8}\b/gi)) tokenValues.add(hex[0].toLowerCase());
}

// Разбор достаточно грубый: комментарии и @-блоки снимаются, остаётся
// «селектор { тело }». Полноценный парсер тут не нужен — проверка ищет форму
// правила, а не считает каскад.
function rules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ selector: m[1].trim().replace(/\s+/g, " "), body: m[2] }))
    .filter((rule) => rule.selector && !rule.selector.startsWith("@"));
}

const found = { stateWithoutColor: [], literal: [], tinyFont: [], gradient: [] };

for (const file of walk(APP)) {
  const name = path.basename(file);
  if (name === TOKENS) continue;
  const relative = path.relative(ROOT, file).split(path.sep).join("/");
  const css = fs.readFileSync(file, "utf8");

  for (const { selector, body } of rules(css)) {
    if (STATE.test(selector)) {
      const setsBackground = /(^|;|\s)background(-color)?\s*:/.test(body);
      const setsColor = /(^|;|\s)color\s*:/.test(body);
      if (setsBackground && !setsColor) found.stateWithoutColor.push(`${relative} :: ${selector}`);
    }
    for (const [hex] of body.matchAll(/#[0-9a-f]{3,8}\b/gi)) {
      const value = hex.toLowerCase();
      if (NEUTRAL.has(value) || tokenValues.has(value)) continue;
      found.literal.push(`${relative} :: ${selector} :: ${value}`);
    }
    // Только px. rem/em/% зависят от контекста, и статически их не посчитать —
    // проверять их здесь значило бы выдумывать. Живой замер кегля делается
    // обходом отрисованного DOM, эта проверка ловит лишь явный литерал.
    for (const [declaration] of body.matchAll(/[^;{}]*(?:linear|radial|conic)-gradient[^;{}]*/gi)) {
      if (!OFF_TOKEN_IN_GRADIENT.test(declaration)) continue;
      // background-image: none и переопределение градиента на сплошной цвет —
      // это снятие градиента, а не его добавление.
      if (/:\s*none\b/.test(declaration)) continue;
      found.gradient.push(`${relative} :: ${selector}`);
      break;
    }
    for (const [, size] of body.matchAll(/(?:^|;|\s)font-size\s*:\s*([0-9]*\.?[0-9]+)px/gi)) {
      if (Number(size) >= MIN_FONT_PX) continue;
      found.tinyFont.push(`${relative} :: ${selector} :: ${size}px`);
    }
  }
}

const debt = fs.existsSync(DEBT_FILE)
  ? JSON.parse(fs.readFileSync(DEBT_FILE, "utf8"))
  : { stateWithoutColor: [], literal: [], tinyFont: [], gradient: [] };

if (process.argv.includes("--write-debt")) {
  fs.writeFileSync(
    DEBT_FILE,
    `${JSON.stringify(
      {
        _: "Зафиксированный долг. Проверка (infrastructure/scripts/check-design-cascade.js) валится на всём, чего здесь нет. Список может только уменьшаться: починили — удалите строку.",
        stateWithoutColor: [...new Set(found.stateWithoutColor)].sort(),
        literal: [...new Set(found.literal)].sort(),
        tinyFont: [...new Set(found.tinyFont)].sort(),
        gradient: [...new Set(found.gradient)].sort(),
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `Долг записан: ${new Set(found.stateWithoutColor).size} правил состояния без цвета, ` +
      `${new Set(found.literal).size} литералов мимо токенов, ` +
      `${new Set(found.tinyFont).size} объявлений кегля меньше ${MIN_FONT_PX}px, ` +
      `${new Set(found.gradient).size} декоративных градиентов.`,
  );
  process.exit(0);
}

const problems = [];
const known = {
  stateWithoutColor: new Set(debt.stateWithoutColor || []),
  literal: new Set(debt.literal || []),
  tinyFont: new Set(debt.tinyFont || []),
  gradient: new Set(debt.gradient || []),
};

for (const entry of new Set(found.stateWithoutColor)) {
  if (known.stateWithoutColor.has(entry)) continue;
  problems.push(
    `${entry}\n      задаёт фон и не задаёт color. Цвет придёт из другого правила, написанного под другой фон — так пропал текст пункта меню при наведении. Объявите color явно.`,
  );
}
for (const entry of new Set(found.literal)) {
  if (known.literal.has(entry)) continue;
  problems.push(`${entry}\n      цвет литералом мимо app/${TOKENS}. Возьмите значение из токена.`);
}
for (const entry of new Set(found.gradient)) {
  if (known.gradient.has(entry)) continue;
  problems.push(
    `${entry}\n      градиент мимо var(--accent-gradient). MASTER.md (Accent) разрешает его только ` +
      `на активном пункте навигации, основном CTA и заливке графика; всё остальное — декоративный шум.`,
  );
}
for (const entry of new Set(found.tinyFont)) {
  if (known.tinyFont.has(entry)) continue;
  problems.push(
    `${entry}\n      кегль меньше ${MIN_FONT_PX}px — MASTER.md, Typography: «helper: не меньше 12px». ` +
      `Если это подпись внутри крупного блока, возьмите max(${MIN_FONT_PX}px, .83em): он держит пол и сохраняет пропорцию.`,
  );
}

// Храповик должен затягиваться: строки, которых больше нет в коде, обязаны
// уйти и из долга, иначе он тихо разрешает вернуть дефект обратно.
const stale = [
  ...[...known.stateWithoutColor].filter((entry) => !new Set(found.stateWithoutColor).has(entry)),
  ...[...known.literal].filter((entry) => !new Set(found.literal).has(entry)),
  ...[...known.tinyFont].filter((entry) => !new Set(found.tinyFont).has(entry)),
  ...[...known.gradient].filter((entry) => !new Set(found.gradient).has(entry)),
];

if (problems.length > 0) {
  console.error("Проверка каскада не пройдена:\n");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(`\nВсего новых замечаний: ${problems.length}. Канон: design-system/tappix/MASTER.md`);
  process.exit(1);
}

console.log(
  `Каскад в порядке: новых правил состояния без цвета нет, новых литералов мимо токенов нет, ` +
    `нового мелкого кегля нет, новых декоративных градиентов нет. ` +
    `В долге ${known.stateWithoutColor.size} + ${known.literal.size} + ${known.tinyFont.size} + ${known.gradient.size} записей.`,
);
if (stale.length > 0) {
  console.log(`\nМожно вычеркнуть из долга — этих строк в коде больше нет (${stale.length}):`);
  for (const entry of stale.slice(0, 40)) console.log(`  - ${entry}`);
  if (stale.length > 40) console.log(`  … и ещё ${stale.length - 40}`);
}
