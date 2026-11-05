import assert from 'node:assert/strict';
import test from 'node:test';
import { imports, validateImports } from './style-architecture.mjs';

const valid = {
  'app/layout.tsx': 'import "../styles/global";',
  'styles/global.ts': 'import "../app/tokens.css"; import "../app/globals.css";',
  'components/card.tsx': 'import styles from "./card.module.css";',
};
const order = ['tokens.css', 'globals.css'];

test('allows existing ordered globals and colocated modules', () => {
  assert.deepEqual(validateImports(valid, order), []);
});
test('requires exactly one root style entry', () => {
  for (const source of ['', 'import "../styles/global"; import "../styles/global";']) {
    assert.match(validateImports({ ...valid, 'app/layout.tsx': source }, order).join(), /load styles\/global once/);
  }
});
test('rejects a new overriding stylesheet or reordered legacy imports', () => {
  assert.match(validateImports({ ...valid, 'components/card.tsx': 'import "../app/fix-v99.css";' }, order).join(), /global CSS import/);
  assert.match(validateImports(valid, [...order].reverse()).join(), /order differs/);
});
test('rejects route-dependent global styles and inverted UI dependencies', () => {
  assert.match(validateImports({ ...valid, 'app/a/page.tsx': 'import "../../styles/global";' }, order).join(), /only root layout/);
  assert.match(validateImports({ ...valid, 'lib/a.ts': 'import { x } from "@/components/card";' }, order).join(), /must not depend/);
});
test('reads real imports, exports and lazy imports rather than comments', () => {
  assert.deepEqual(imports('// import "fake.css";\nexport * from "./a"; import("./b.css"); require("./c.css");'), ['./a', './b.css', './c.css']);
});
