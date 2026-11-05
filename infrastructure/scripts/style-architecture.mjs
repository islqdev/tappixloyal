import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import postcss from 'postcss';
import { removeExactDuplicates } from './css-duplicates.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const app = path.join(root, 'apps/business');
const require = createRequire(path.join(app, 'package.json'));
const ts = require('typescript');

export function imports(source, name = 'source.tsx') {
  const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(tree) === 'require') && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) found.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

export function validateImports(files, expectedOrder) {
  const errors = [];
  const actualOrder = imports(files['styles/global.ts'] ?? '').map(value => value.replace('../app/', ''));
  if (JSON.stringify(actualOrder) !== JSON.stringify(expectedOrder)) errors.push('Global stylesheet order differs from styles/legacy-order.json. Review cascade changes explicitly.');
  if (imports(files['app/layout.tsx'] ?? '').filter(value => value === '../styles/global').length !== 1) errors.push('Root layout must load styles/global once.');
  for (const [file, source] of Object.entries(files)) {
    for (const target of imports(source, file)) {
      if (target.endsWith('.css') && !target.endsWith('.module.css') && file !== 'styles/global.ts') errors.push(`${file}: global CSS import ${target}; use a colocated CSS Module.`);
      if (target.includes('styles/global') && file !== 'app/layout.tsx') errors.push(`${file}: only root layout may load global styles.`);
      if (file.startsWith('lib/') && /(?:^|\/)components\//.test(target)) errors.push(`${file}: shared lib must not depend on UI components (${target}).`);
    }
  }
  return errors;
}

function sources(dir, base = dir) {
  return Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    if (['node_modules', '.next'].includes(item.name)) return [];
    const full = path.join(dir, item.name);
    if (item.isDirectory()) return Object.entries(sources(full, base));
    return /\.(ts|tsx)$/.test(item.name) ? [[path.relative(base, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8')]] : [];
  }));
}

export function checkStyles({ fix = false } = {}) {
  const expected = JSON.parse(fs.readFileSync(path.join(app, 'styles/legacy-order.json'), 'utf8'));
  const errors = validateImports(sources(app), expected);
  const files = expected.map(name => path.join(app, 'app', name));
  const roots = files.map(file => postcss.parse(fs.readFileSync(file, 'utf8'), { from: file }));
  const duplicates = removeExactDuplicates(roots);
  if (fix && !errors.length) {
    roots.forEach((tree, index) => {
      const text = tree.toString();
      if (text !== fs.readFileSync(files[index], 'utf8')) fs.writeFileSync(files[index], text);
    });
  } else if (duplicates) {
    errors.push(`${duplicates} exact duplicate global declarations. Run npm run styles:dedupe, then review the diff and visual checks.`);
  }
  return { errors, globalFiles: files.length, duplicates };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkStyles({ fix: process.argv.includes('--fix-duplicates') });
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
}
