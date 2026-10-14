import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { run } from './seed-showcase.mjs';

const approved = {
  APP_ENV: 'demo', TAPPIX_SEED_SHOWCASE: '1', TAPPIX_DEMO_PROJECT: 'tappixpr20260928',
  TAPPIX_DEMO_DOCKER_CONTEXT: 'desktop-linux',
  TAPPIX_DEMO_DOCKER_HOST: 'unix:///tmp/demo-desktop.sock',
  TAPPIX_DEMO_CONTAINER: 'tappixpr20260928-postgres-1',
  TAPPIX_DEMO_DATABASE: 'tappix', TAPPIX_DEMO_USER: 'tappix',
  TAPPIX_DEMO_APPROVED_TARGET: 'desktop-linux|unix:///tmp/demo-desktop.sock|tappixpr20260928/tappixpr20260928-postgres-1/tappix@tappix',
};
const context = { Name: 'desktop-linux', Endpoints: { docker: { Host: approved.TAPPIX_DEMO_DOCKER_HOST } } };
const container = {
  Id: 'a'.repeat(64), State: { Running: true },
  Config: { Env: [], Labels: {
    'com.docker.compose.project': approved.TAPPIX_DEMO_PROJECT,
    'com.docker.compose.service': 'postgres',
    'com.docker.compose.project.config_files': '/qa/docker-compose.yml',
  } },
};

function invoke(args = [], env = {}, inspected = container, execution = { status: 0, stdout: 'SHOWCASE_CREATED\n' }, reuseFile, inspectedContext = context) {
  const directory = reuseFile ? null : mkdtempSync(fileURLToPath(new URL('./.showcase-test-', import.meta.url)));
  const file = reuseFile ?? join(directory, 'credentials.json');
  const calls = [], output = [];
  try {
    const status = run(args, { TAPPIX_DEMO_CREDENTIALS_FILE: file, ...env }, {
      execute: (...args) => {
        calls.push(args);
        if (calls.length === 1) return { status: 0, stdout: JSON.stringify(inspectedContext) };
        return calls.length === 2 ? { status: 0, stdout: JSON.stringify(inspected) } : execution;
      },
      log: value => output.push(value),
    });
    let credentials, mode;
    try { credentials = JSON.parse(readFileSync(file, 'utf8')); mode = statSync(file).mode & 0o777; } catch {}
    return { status, calls, output: output.join('\n'), credentials, mode };
  } finally {
    if (directory) rmSync(directory, { recursive: true });
  }
}

test('default and explicit preview are offline and do not create credentials', () => {
  for (const args of [[], ['--preview']]) {
    const result = invoke(args, approved);
    assert.equal(result.status, 0);
    assert.equal(result.calls.length, 0);
    assert.equal(result.credentials, undefined);
    assert.match(result.output, /demo-teply-dvor/);
  }
});

test('application refuses production, unknown environments and missing approvals before inspect', () => {
  for (const APP_ENV of [undefined, '', 'production', 'Production', 'prod', 'staging', 'development', 'test']) {
    const result = invoke(['--apply'], { ...approved, APP_ENV });
    assert.equal(result.status, 2);
    assert.equal(result.calls.length, 0);
  }
  for (const key of [...Object.keys(approved), 'TAPPIX_DEMO_CREDENTIALS_FILE']) {
    const result = invoke(['--apply'], { ...approved, [key]: '' });
    assert.equal(result.status, 2, key);
    assert.equal(result.calls.length, 0, key);
  }
});

test('exact QA project, target and safe identifiers are required', () => {
  const invalid = {
    TAPPIX_DEMO_DOCKER_CONTEXT: ['remote', 'default', 'production'],
    TAPPIX_DEMO_DOCKER_HOST: ['tcp://localhost:2375', 'ssh://qa', 'unix://relative', 'unix:///tmp/socket?remote=1'],
    TAPPIX_DEMO_PROJECT: ['tappix', 'production', 'tappix-production'],
    TAPPIX_DEMO_CONTAINER: ['-postgres', 'postgres;other'],
    TAPPIX_DEMO_DATABASE: ['production', 'postgresql://user@host/db', 'db options=x'],
    TAPPIX_DEMO_USER: ['-admin', 'user options=x', 'prod_admin'],
    TAPPIX_DEMO_APPROVED_TARGET: ['different-target'],
    TAPPIX_DEMO_CREDENTIALS_FILE: ['relative.json'],
  };
  for (const [key, values] of Object.entries(invalid)) {
    for (const value of values) {
      const result = invoke(['--apply'], { ...approved, [key]: value });
      assert.equal(result.status, 2, key + ': ' + value);
      assert.equal(result.calls.length, 0);
    }
  }
});

test('actual Docker labels and environment must match before any exec or credential creation', () => {
  const variants = [
    { ...container, State: { Running: false } },
    { ...container, Id: 'not-an-id' },
    { ...container, Config: { ...container.Config, Env: ['APP_ENV=production'] } },
    ...[
      ['com.docker.compose.project', 'tappixproduction'],
      ['com.docker.compose.project', 'tappixpr20260929'],
      ['com.docker.compose.service', 'api'],
      ['com.docker.compose.project.config_files', '/qa/docker-compose.production.yml'],
    ].map(([key, value]) => ({ ...container, Config: { ...container.Config,
      Labels: { ...container.Config.Labels, [key]: value } } })),
  ];
  for (const inspected of variants) {
    const result = invoke(['--apply'], approved, inspected);
    assert.equal(result.status, 2);
    assert.equal(result.calls.length, 2);
    assert.equal(result.credentials, undefined);
  }
});

test('unknown flags cannot accidentally activate seeding', () => {
  for (const args of [['--reset'], ['--apply', '--force'], ['--preview', '--apply']]) {
    const result = invoke(args, approved);
    assert.equal(result.status, 2);
    assert.equal(result.calls.length, 0);
  }
});

test('approved execution pins container ID, uses local socket, and privately stores a random demo password', () => {
  const result = invoke(['--apply'], { ...approved, TAPPIX_DEMO_APP_URL: 'http://localhost:19088',
    PGHOST: 'production', PGOPTIONS: '-c anything=anything', PGPASSWORD: 'real-password' });
  assert.equal(result.status, 0);
  assert.equal(result.calls.length, 3);
  const [binary, args, options] = result.calls[2];
  assert.equal(binary, 'docker');
  assert.ok(args.includes(container.Id));
  assert.ok(args.includes('/var/run/postgresql'));
  assert.ok(args.includes('-X'));
  assert.ok(args.includes('--no-password'));
  assert.ok(args.includes('--single-transaction'));
  assert.ok(args.includes('ON_ERROR_STOP=1'));
  assert.equal(options.shell, false);
  assert.equal(result.mode, 0o600);
  assert.equal(result.credentials.email, 'owner@teply-dvor.example.invalid');
  assert.match(result.credentials.password, /^[A-Za-z0-9_-]{32}$/);
  assert.ok(options.input.includes(result.credentials.password));
  assert.ok(!JSON.stringify(args).includes(result.credentials.password));
  assert.ok(!result.output.includes(result.credentials.password));
  assert.ok(!options.input.includes('real-password'));
  assert.match(result.output, /http:\/\/localhost:19088\/join\/demo-teply-dvor/);
});

test('reruns reuse the same private credentials; insecure file permissions refuse exec', () => {
  const directory = mkdtempSync(fileURLToPath(new URL('./.showcase-test-', import.meta.url)));
  const file = join(directory, 'credentials.json');
  try {
    const first = invoke(['--apply'], approved, container, undefined, file);
    const second = invoke(['--apply'], approved, container, { status: 0, stdout: 'SHOWCASE_EXISTS\n' }, file);
    assert.equal(first.status, 0);
    assert.equal(second.status, 0);
    assert.deepEqual(first.credentials, second.credentials);
    chmodSync(file, 0o644);
    const refused = invoke(['--apply'], approved, container, undefined, file);
    assert.equal(refused.status, 2);
    assert.equal(refused.calls.length, 2);
  } finally { rmSync(directory, { recursive: true }); }
});

test('database failure never prints SQL, password or success links', () => {
  const result = invoke(['--apply'], approved, container, { status: 3, stderr: 'secret SQL context' });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.output, /secret SQL|Guest entry:|ready/);
  assert.ok(!result.output.includes(result.credentials.password));
});

test('SQL is append-only, tenant-specific, collision guarded, and never queues outbound work', () => {
  const sql = readFileSync(new URL('../seeds/showcase.sql', import.meta.url), 'utf8');
  assert.match(sql, /current_database\(\)/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /showcase\.seeded\.v1/);
  assert.match(sql, /RAISE EXCEPTION 'Showcase identity collision/);
  assert.match(sql, /RETURN;/);
  assert.doesNotMatch(sql, /\b(?:DELETE\s+FROM|TRUNCATE|DROP\s|UPDATE\s|ON\s+CONFLICT|ALTER\s+DATABASE)\b/i);
  const inserted = [...sql.matchAll(/INSERT INTO\s+(\w+)/g)].map(match => match[1]);
  const allowed = new Set(['companies', 'branches', 'users', 'company_memberships',
    'subscriptions', 'company_modules', 'company_settings', 'subscription_overrides',
    'devices', 'smart_links', 'customers', 'visits', 'sales_transactions',
    'sales_transaction_items', 'payments', 'bonus_ledger', 'bonus_lots',
    'loyalty_rules', 'reward_definitions', 'reward_rules', 'customer_reward_progress',
    'customer_rewards', 'reward_transactions', 'audit_logs']);
  assert.ok(inserted.length > 15);
  for (const table of inserted) assert.ok(allowed.has(table), table);
  for (const table of ['visits', 'bonus_ledger', 'bonus_lots', 'reward_transactions']) assert.ok(inserted.includes(table), table);
  assert.doesNotMatch(sql, /10000000-0000-0000-0000-00000000000[12]|dentline|docmed/i);
  assert.match(sql, /example\.invalid/);
  assert.match(sql, /Демонстрационные данные/);
});

test('private random demo owner password is usable without forced rotation', () => {
  const sql = readFileSync(new URL('../seeds/showcase.sql', import.meta.url), 'utf8');
  assert.match(sql, /gen_salt\('bf',12\)\),'company_owner','active',false/);
});

test('both daemon calls pin the approved local endpoint and discard inherited Docker routing', () => {
  const result = invoke(['--apply'], { ...approved, DOCKER_HOST: 'tcp://remote:2375',
    DOCKER_CONTEXT: 'remote', DOCKER_CONFIG: '/tmp/remote-config', DOCKER_TLS_VERIFY: '1' });
  assert.equal(result.status, 0);
  for (const [, args, options] of result.calls.slice(1)) {
    assert.deepEqual(args.slice(0, 2), ['--host', approved.TAPPIX_DEMO_DOCKER_HOST]);
    for (const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_CONFIG','DOCKER_TLS_VERIFY']) {
      assert.equal(options.env[key], undefined);
    }
  }
  assert.equal(result.credentials.target, approved.TAPPIX_DEMO_APPROVED_TARGET);
});

test('a context whose endpoint changed or is remote fails before contacting the daemon', () => {
  for (const Host of ['unix:///tmp/different.sock', 'ssh://remote', 'tcp://remote:2375']) {
    const result = invoke(['--apply'], approved, container, undefined, undefined,
      { Name: 'desktop-linux', Endpoints: { docker: { Host } } });
    assert.equal(result.status, 2);
    assert.equal(result.calls.length, 1);
    assert.equal(result.credentials, undefined);
  }
});

test('seed loyalty levels agree with API thresholds at every boundary', () => {
  const seed = readFileSync(new URL('../seeds/showcase.sql', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../../apps/api/internal/httpapi/api.go', import.meta.url), 'utf8');
  const seedThresholds = [...seed.matchAll(/WHEN visit_counts\[i\] >= (\d+) THEN '(vip|gold|silver)'/g)]
    .map(([, n, level]) => [Number(n), level]);
  const apiThresholds = [...api.matchAll(/WHEN total_visits\+1>=(\d+) THEN '(vip|gold|silver)'/g)]
    .map(([, n, level]) => [Number(n), level]);
  assert.deepEqual(seedThresholds, apiThresholds);
  assert.deepEqual(seedThresholds, [[50, 'vip'], [25, 'gold'], [10, 'silver']]);
});
