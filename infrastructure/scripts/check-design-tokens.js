#!/usr/bin/env node
// Держит оформление на одном источнике значений.
//
// До появления tokens.css :root определялся в пяти файлах, и фирменный цвет
// зависел от порядка импортов в layout.tsx — получилось пять разных акцентов,
// ни один из которых не совпадал с MASTER.md. Проверки ниже описаны шире, чем
// та правка: они ловят не конкретные пять значений, а само возвращение второго
// источника, любой из вытесненных акцентов и нарушение контраста.

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const APP = path.join(ROOT, "apps/business/app");
const TOKENS = "tokens.css";

// Акценты предыдущих поколений. Любой из них в коде означает, что цвет снова
// живёт мимо токена.
const SUPERSEDED = ["#6952e8", "#5b4bce", "#6558d9", "#5b55e7", "#2563eb", "#5540cf", "#5548c8"];

// Токены, без которых MASTER.md не реализован.
const REQUIRED = [
  "--app-bg", "--surface", "--surface-subtle", "--text", "--text-muted", "--border",
  "--accent", "--accent-hover", "--accent-soft", "--success", "--success-soft",
  "--warning", "--warning-soft", "--danger", "--danger-soft", "--focus",
];

// Пары, для которых MASTER.md требует AA 4.5:1.
const CONTRAST_PAIRS = [
  ["--text", "--surface"], ["--text", "--app-bg"], ["--text", "--surface-subtle"],
  ["--text-muted", "--surface"], ["--text-muted", "--app-bg"], ["--text-muted", "--surface-subtle"],
  ["--accent", "--surface"], ["--success", "--surface"], ["--warning", "--surface"], ["--danger", "--surface"],
  // --text-tertiary в MASTER.md нет, но в коде он используется как текст, а не
  // только как графика. Без этих пар #64748b прошёл бы молча — тот самый
  // оттенок, который MASTER.md отверг за 4.34:1 на --surface-subtle.
  ["--text-tertiary", "--surface"], ["--text-tertiary", "--app-bg"], ["--text-tertiary", "--surface-subtle"],
  // Навигационная панель. Пары стоят здесь именно потому, что панель уже
  // дважды меняла светлоту: тёмная в premium-v12, светлая, снова тёмная, снова
  // светлая. На каждом развороте ломался тот цвет, чью пару никто не считал —
  // однажды это дало 1.86:1. Пары переживают развороты, значения нет.
  ["--nav-text", "--nav"], ["--nav-muted", "--nav"], ["--nav-strong", "--nav"],
  ["--nav-text", "--nav-hover"], ["--nav-muted", "--nav-hover"], ["--nav-strong", "--nav-hover"],
];

// --accent на --nav несёт не текст, а плашку активного пункта: MASTER.md
// требует для UI-графики 3:1, а не 4.5:1. Отдельный список, чтобы порог не
// пришлось занижать для всех пар сразу. Точки статуса связи — тоже графика.
const GRAPHIC_PAIRS = [["--accent", "--nav"], ["--nav-border", "--nav"], ["--nav-success", "--nav-hover"], ["--nav-danger", "--nav-hover"]];
const GRAPHIC = 3;
const AA = 4.5;

const problems = [];

function walk(dir, exts) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === ".next" ? [] : walk(full, exts);
    return exts.some((e) => entry.name.endsWith(e)) ? [full] : [];
  });
}

function relative(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

// 1. Единственный :root.
for (const file of walk(APP, [".css"])) {
  if (path.basename(file) === TOKENS) continue;
  if (/:root\s*\{/.test(fs.readFileSync(file, "utf8"))) {
    problems.push(`${relative(file)}: определяет :root. Значения живут только в app/${TOKENS}.`);
  }
}

// 2. Вытесненные акценты.
const sources = [...walk(APP, [".css", ".tsx"]), ...walk(path.join(ROOT, "apps/business/components"), [".tsx"])];
for (const file of sources) {
  if (path.basename(file) === TOKENS) continue;
  const text = fs.readFileSync(file, "utf8").toLowerCase();
  for (const hex of SUPERSEDED) {
    if (text.includes(hex)) {
      problems.push(`${relative(file)}: содержит ${hex} — акцент прошлого поколения. Используйте var(--accent).`);
    }
  }
}

// 2b. Приёмы, которые MASTER.md запрещает поимённо: «Никакого glassmorphism,
// декоративного шума и нефункциональных градиентов». Правило было записано с
// самого начала, но ничем не проверялось — и нарушалось молча: backdrop-filter
// оказался в 21 таблице, включая две новые, прошедшие ревью.
//
// Проверка работает храповиком. Файлы ниже — зафиксированный долг: они уже
// нарушают канон, и валить на них CI бессмысленно, пока их не переписали.
// Любой файл вне списка обязан быть чистым, поэтому долг может только
// уменьшаться. Убрали стекло из файла — удалите его отсюда, и вернуть его
// обратно уже не получится.
const GLASS_DEBT = new Set([
  "app-shell-v4.css", "dashboard-v2.css", "design-system-v3.css", "experience-v4.css",
  "globals.css", "guest-isolation.css", "guest-portal.css", "loyalty-workbench-v5.css",
  "marketing.css", "modal.css", "modules-v4.css", "nfc-manager.css", "platform-v2.css",
  "premium-v12.css", "premium-wallet.css", "product-redesign-v11.css", "product-shell.css",
  "provisioning-wizard.css", "reward-builder.css", "scanner.css", "staff-mode-v8.css",
]);
for (const file of walk(APP, [".css"])) {
  const name = path.basename(file);
  if (GLASS_DEBT.has(name)) continue;
  if (/backdrop-filter\s*:/i.test(fs.readFileSync(file, "utf8"))) {
    problems.push(`${relative(file)}: backdrop-filter — glassmorphism запрещён (MASTER.md, Product principles).`);
  }
}

// 3. Палитра MASTER.md реализована, и значения читаются.
const tokensCss = fs.readFileSync(path.join(APP, TOKENS), "utf8").split(/html\[data-theme="dark"\]\s*\{/)[0];
const declared = new Map();
for (const [, name, value] of tokensCss.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+)/gi)) {
  declared.set(name.trim(), value.trim());
}
for (const token of REQUIRED) {
  if (!declared.has(token)) problems.push(`app/${TOKENS}: нет токена ${token} из MASTER.md.`);
}

// 3b. Значения совпадают с каноном, а не только имена. Раньше проверялось лишь
// наличие токенов и их контраст, поэтому реализация год держала тёплую гамму
// (#825720 вместо #6352ee, #f3f1ec вместо #f8fafc), а комментарий в tokens.css
// утверждал обратное. Ни одна проверка этого не видела.
const master = path.join(ROOT, "design-system/tappix/MASTER.md");
if (fs.existsSync(master)) {
  const block = /:root\s*\{([\s\S]*?)\}/.exec(fs.readFileSync(master, "utf8"));
  if (block) {
    for (const [, name, value] of block[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      const canon = value.trim().toLowerCase();
      const actual = (declared.get(name.trim()) || "").trim().toLowerCase();
      // --text-muted расходится намеренно: канонический #64748b даёт 4.34:1 на
      // --surface-subtle и нарушает требование AA из того же документа.
      if (name.trim() === "--text-muted") continue;
      if (actual && actual !== canon) {
        problems.push(`app/${TOKENS}: ${name.trim()} = ${actual}, канон MASTER.md требует ${canon}.`);
      }
    }
  }
}

// 4. Контраст — MASTER.md требует AA 4.5:1 для обычного текста.
function channel(v) {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex) {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(full.slice(i, i + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function hex(value) {
  if (!value) return null;
  let v = value.trim();
  for (let depth = 0; depth < 8; depth += 1) {
    const ref = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(v);
    if (!ref) break;
    v = (declared.get(ref[1]) || "").trim();
  }
  v = v.replace(/\s*!important\s*$/i, "").trim();
  return /^#[0-9a-f]{3}$|^#[0-9a-f]{6}$/i.test(v) ? v : null;
}

// 4b. Белый текст на акцентном градиенте — по каждому стопу отдельно.
//
// Градиент разрешён MASTER.md (раздел Accent) на активном пункте навигации, на
// основном CTA и в заливке графика; на первых двух поверх него лежит белый
// текст. Считать контраст по усреднённому цвету бессмысленно: текст лежит на
// всей длине градиента, и порог задаёт самый светлый стоп. Проверка ловит
// подмену любого стопа на более светлый — ровно тот способ, которым градиент
// может тихо перестать быть читаемым, оставаясь «в токенах».
const GRADIENT_STOPS = ["--accent-gradient-from", "--accent-gradient-via", "--accent-gradient-to"];
for (const stop of GRADIENT_STOPS) {
  const value = hex(`var(${stop})`);
  if (!value) {
    problems.push(`app/${TOKENS}: нет стопа градиента ${stop} или он не читается как hex.`);
    continue;
  }
  const value_ratio = ratio("#ffffff", value);
  if (value_ratio < AA) {
    problems.push(`белый текст на ${stop} (${value}) = ${value_ratio.toFixed(2)}:1, требуется ${AA}:1 (MASTER.md, Accent).`);
  }
}

for (const [fg, bg] of CONTRAST_PAIRS) {
  const a = hex(`var(${fg})`);
  const b = hex(`var(${bg})`);
  if (!a || !b) continue;
  const value = ratio(a, b);
  if (value < AA) {
    problems.push(`контраст ${fg} на ${bg} = ${value.toFixed(2)}:1, требуется ${AA}:1 (MASTER.md, Accessibility).`);
  }
}

for (const [fg, bg] of GRAPHIC_PAIRS) {
  const a = hex(`var(${fg})`);
  const b = hex(`var(${bg})`);
  if (!a || !b) continue;
  const value = ratio(a, b);
  // --nav-border — волосяной разделитель, а не носитель смысла: он ниже 3:1
  // осознанно, и проверка на него не распространяется. Оставлен в списке,
  // чтобы значение нельзя было поменять, не увидев этой строки.
  if (fg === "--nav-border") continue;
  if (value < GRAPHIC) {
    problems.push(`контраст ${fg} на ${bg} = ${value.toFixed(2)}:1, для UI-графики требуется ${GRAPHIC}:1 (MASTER.md, Accessibility).`);
  }
}

// Контраст реально отрисованных сочетаний здесь не проверяется намеренно.
// Статически не видно ни каскада, ни того, содержит ли элемент текст или иконку,
// поэтому такая проверка даёт десятки ложных срабатываний на перебитых правилах.
// Это делает axe в tests/e2e/accessibility.spec.ts — на живых страницах, с
// настоящим каскадом и правильным порогом для графики. Именно он поймал
// регрессию, которую пары токенов выше пропустили.

if (problems.length > 0) {
  console.error("Проверка токенов оформления не пройдена:\n");
  for (const problem of problems) console.error("  - " + problem);
  console.error(`\nВсего замечаний: ${problems.length}. Канон: design-system/tappix/MASTER.md`);
  process.exit(1);
}
console.log(`Токены оформления в порядке: один :root, ${REQUIRED.length} семантических токенов, ${CONTRAST_PAIRS.length} пар проходят AA, ${GRAPHIC_PAIRS.length - 1} пара проходит 3:1 для UI-графики.`);
