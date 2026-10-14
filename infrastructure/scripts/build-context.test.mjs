import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const sensitive = [
  '.env', '.env.production', 'apps/business/.env.local',
  'infrastructure/secrets/metrics_token', 'backups/customer.sql.gz',
  'artifacts/session.json', 'strix_runs/report.json', 'test-results/trace.zip',
  'playwright-report/index.html', '.git/config', '.codex/session.json',
  'private.pem', 'keys/signing.key', 'data/restore.dump',
  'local-credentials.json', 'node_modules/cache', 'apps/business/node_modules/cache',
  'apps/business/.next/server.js',
];

for (const ignoreFile of ['.dockerignore', 'apps/api/.dockerignore']) {
  test(`${ignoreFile}: Docker excludes private fixtures from the build context`, t => {
    const root = mkdtempSync(join(tmpdir(), 'tappix-context-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const context = join(root, 'context');
    mkdirSync(context);
    writeFileSync(join(context, '.dockerignore'), readFileSync(ignoreFile));
    for (const file of [...sensitive, 'package.json', 'cmd/server/main.go', 'app/page.tsx']) {
      mkdirSync(dirname(join(context, file)), { recursive: true });
      writeFileSync(join(context, file), 'synthetic fixture only');
    }
    writeFileSync(join(context, 'Dockerfile'), 'FROM scratch\nCOPY . /\n');
    const result = spawnSync('docker', ['build', '--network=none', '--output', `type=local,dest=${join(root, 'out')}`, context], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    for (const file of sensitive) assert.equal(existsSync(join(root, 'out', file)), false, `${file} leaked`);
    for (const file of ['package.json', 'cmd/server/main.go', 'app/page.tsx']) assert.ok(existsSync(join(root, 'out', file)), `${file} was incorrectly excluded`);
  });
}
