import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { prepare, run, sourceFiles } from './strix-audit.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'strix-guard-test-'));
  t.after(() => rmSync(root, { recursive: true }));
  for (const file of [...sourceFiles, 'infrastructure/security/strix-scope.md', '.env', 'infrastructure/secrets/other_key']) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), 'test fixture');
  }
  return root;
}
test('snapshot only contains allowlisted source; never env, keys or Git', t => {
  const root = fixture(t);
  const { snapshot, work } = prepare(root);
  const files = readdirSync(snapshot, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => relative(snapshot, join(f.parentPath, f.name))).sort();
  assert.deepEqual(files, [...sourceFiles].sort());
  assert.equal(JSON.parse(readFileSync(join(work, 'manifest.json'))).budgetUSD, 1.5);
});
test('run fails closed without a key and rejects ambiguous arguments', t => {
  const root = fixture(t);
  assert.throws(() => run(root, ['--run']), /Missing/);
  assert.throws(() => run(root, []), /Use/);
  assert.throws(() => run(root, ['--run', '--target', 'https://example.com']), /Use/);
});
test('snapshot rejects symlink escape', t => {
  const root = fixture(t);
  unlinkSync(join(root, sourceFiles[0]));
  symlinkSync(join(root, '.env'), join(root, sourceFiles[0]));
  assert.throws(() => prepare(root), /rejected/);
});
