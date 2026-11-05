import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const current = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const digest = 'c'.repeat(64);
const web = `registry.example.test/tappix/web@sha256:${digest}`;
const api = `registry.example.test:5000/tappix/api@sha256:${digest}`;
const secret = 'synthetic-secret-never-print';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'tappix-deploy-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['bin', 'infrastructure/scripts', 'infrastructure/secrets']) mkdirSync(join(root, dir), { recursive: true });
  for (const name of ['deploy-production.sh', 'rollback-production.sh', 'release-common.sh', 'validate-release.mjs', 'validate-production-dsn.mjs']) {
    const path = `infrastructure/scripts/${name}`;
    if (existsSync(path)) writeFileSync(join(root, path), readFileSync(path));
  }
  symlinkSync(process.execPath, join(root, 'bin/node'));
  const fake = `#!/usr/bin/env node
const fs = require('node:fs');
const name = require('node:path').basename(process.argv[1]);
const args = process.argv.slice(2);
const env = process.env;
fs.appendFileSync('events.jsonl', JSON.stringify({ name, args, envFile: env.TAPPIX_PRODUCTION_ENV_FILE, sha: env.RELEASE_SHA, web: env.TAPPIX_WEB_IMAGE, api: env.TAPPIX_API_IMAGE }) + '\\n');
const fail = () => { console.error('${secret}'); process.exit(1); };
if (name === 'git') {
  if (args[0] === 'status') { if (env.GIT_FAIL) fail(); if (env.DIRTY) console.log(' M changed'); }
  else if (args[0] === 'rev-parse') {
    if (env.GIT_REF_FAIL) fail();
    console.log(args.at(-1) === '${previous}^{commit}' ? '${previous}' : '${current}');
  } else if (args[0] === 'cat-file' && args[1] === '-e' && ['000053_auth_epoch.up.sql','000054_company_auth_epoch.up.sql'].some(file => args[2] === env.RELEASE_SHA + ':apps/api/migrations/' + file)) {
    if (env.PRE_EPOCH_RELEASE) fail();
    if (env.PRE_COMPANY_EPOCH_RELEASE && args[2].includes('000054_')) fail();
  } else process.exit(99);
} else if (name === 'docker') {
  if (args.includes('logs') || args.includes('down') || args.includes('build')) process.exit(99);
  if (env.DOCKER_FAIL && args.includes(env.DOCKER_FAIL)) fail();
  if (args.includes('config')) console.log(JSON.stringify({ services: { api: {}, web: {}, caddy: { ports: [80, 443].map(port => ({target: port, published: String(port), protocol: 'tcp'})) } } }));
  if (args.includes('exec') && env.HEALTH_FAIL && args.includes(env.HEALTH_FAIL)) fail();
} else if (name === 'curl') {
  if (env.CURL_FAIL) fail();
  process.stdout.write(env.HTTP_STATUS || '200');
} else if (name === 'migrate') {
  if (env.MIGRATION_FAIL) fail();
} else process.exit(99);
`;
  for (const name of ['git', 'docker', 'curl', 'migrate']) writeFileSync(join(root, 'bin', name), fake, { mode: 0o700 });
  // Record retries without starting another Node process for every fake sleep.
  writeFileSync(join(root, 'bin/sleep'), '#!/bin/sh\nprintf \'{"name":"sleep","args":["%s"]}\\n\' "$1" >> events.jsonl\n', { mode: 0o700 });
  writeFileSync(join(root, 'infrastructure/scripts/migrate-production.sh'), '#!/bin/sh\nexec migrate\n');
  writeFileSync(join(root, 'infrastructure/scripts/check-production-network.mjs'), `
import fs from 'node:fs';
JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync('events.jsonl', JSON.stringify({name: 'network-check', args: []}) + '\\n');
if (process.env.NETWORK_FAIL) process.exit(2);
`);
  for (const file of ['metrics_token', 'alert_telegram_token', 'alert_telegram_chat_id']) writeFileSync(join(root, 'infrastructure/secrets', file), secret);
  function run(mode = 'deploy', overrides = {}, env = {}, filename = 'release.env') {
    const config = {
      APP_ENV: 'production', OTP_DEV_MODE: 'false', RELEASE_SHA: mode === 'deploy' ? current : previous,
      TAPPIX_WEB_IMAGE: web, TAPPIX_API_IMAGE: api, APP_DOMAIN: 'app.example.test',
      API_URL: 'https://app.example.test/api/v1', ACME_EMAIL: 'ops@example.test',
      DATABASE_URL: 'postgresql://runtime:synthetic@db.example.test/tappix?sslmode=verify-full',
      REDIS_PASSWORD: secret, JWT_SECRET: secret, INTEGRATION_ENCRYPTION_KEY: secret, METRICS_TOKEN: secret,
      ...overrides,
    };
    writeFileSync(join(root, filename), Object.entries(config).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}='${value}'`).join('\n'));
    const started = performance.now();
    const result = spawnSync('/bin/sh', [`infrastructure/scripts/${mode}-production.sh`, filename], {
      // This bounds the test harness, not the production health checks.
      cwd: root, encoding: 'utf8', timeout: 30000,
      env: { PATH: `${root}/bin:/usr/bin:/bin`, CONFIRM_ROLLBACK: 'tappix',
        MIGRATION_DATABASE_URL: 'postgresql://migrator:synthetic@db.example.test/tappix?sslmode=verify-full', ...env },
    });
    const events = existsSync(join(root, 'events.jsonl')) ? readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : [];
    const probes = events.filter(e => e.name === 'docker' && e.args.includes('exec')).length;
    assert.equal(result.error, undefined,
      `${mode} fixture process error: ${result.error?.code}; elapsed ${Math.round(performance.now() - started)}ms; completed health probes: ${probes}`);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
    return { ...result, events };
  }
  return { root, run };
}

function noEffects(result) {
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(result.events.filter(event => ['docker', 'migrate', 'curl'].includes(event.name)), []);
}

for (const mode of ['deploy', 'rollback']) {
  for (const image of ['registry/web:latest', 'registry/web:v1.2.3', 'registry/web', 'sha256:' + digest,
    'registry/web@sha256:abc', `registry/web@sha256:${'z'.repeat(64)}`, `registry/web@sha256:${digest}\nextra`,
    `https://registry/web@sha256:${digest}`, `--flag@sha256:${digest}`]) {
    test(`${mode} refuses unsafe image ${JSON.stringify(image)}`, t => noEffects(fixture(t).run(mode, { TAPPIX_WEB_IMAGE: image })));
  }
  test(`${mode} validates the API image independently`, t => noEffects(fixture(t).run(mode, { TAPPIX_API_IMAGE: 'registry/api:release' })));
  for (const key of ['RELEASE_SHA', 'TAPPIX_WEB_IMAGE', 'TAPPIX_API_IMAGE']) {
    test(`${mode} refuses release identity inherited from the caller (${key})`, t => {
      noEffects(fixture(t).run(mode, { [key]: undefined }, { RELEASE_SHA: current, TAPPIX_WEB_IMAGE: web, TAPPIX_API_IMAGE: api }));
    });
  }
  for (const [key, value] of [['APP_ENV', 'development'], ['OTP_DEV_MODE', 'true'], ['OTP_DEV_MODE', ''],
    ['TAPPIX_SEED_DEMO', '1'], ['RELEASE_SHA', ''], ['RELEASE_SHA', 'main'],
    ['DATABASE_URL', 'postgresql://user@db/tappix?sslmode=require'], ['APP_DOMAIN', 'app.test/path'],
    ['APP_DOMAIN', ''], ['API_URL', 'http://app.example.test/api/v1']]) {
    test(`${mode} refuses invalid ${key}=${value}`, t => noEffects(fixture(t).run(mode, { [key]: value })));
  }
  for (const flag of ['DIRTY', 'GIT_FAIL', 'GIT_REF_FAIL']) {
    test(`${mode} fails closed for ${flag}`, t => noEffects(fixture(t).run(mode, {}, { [flag]: '1' })));
  }
  test(`${mode} checks clean worktree before sourcing environment`, t => {
    const result = fixture(t).run(mode, { APP_ENV: "production'\necho SOURCE_EXECUTED\n#'" }, { DIRTY: '1' });
    noEffects(result);
    assert.doesNotMatch(result.stdout, /SOURCE_EXECUTED/);
  });
  for (const step of ['config', 'pull', 'up']) {
    test(`${mode} stops on ${step} failure without printing command output`, t => {
      const result = fixture(t).run(mode, {}, { DOCKER_FAIL: step });
      assert.notEqual(result.status, 0);
      if (step !== 'up') assert.equal(result.events.some(e => e.name === 'migrate' || e.args.includes('up')), false);
      assert.equal(result.events.some(e => e.name === 'curl'), false);
      if (step === 'config') assert.equal(result.events.some(e => e.name === 'network-check'), false);
    });
  }
  test(`${mode} refuses unsafe network configuration before mutations`, t => {
    const result = fixture(t).run(mode, {}, { NETWORK_FAIL: '1' });
    assert.equal(result.status, 2);
    assert.ok(result.events.some(e => e.name === 'network-check'));
    assert.equal(result.events.some(e => e.name === 'migrate' || e.args.includes('pull') || e.args.includes('up')), false);
  });
  for (const service of ['api', 'web']) {
    test(`${mode} fails bounded ${service} health checks without dumping logs`, t => {
      const result = fixture(t).run(mode, {}, { HEALTH_FAIL: service });
      assert.notEqual(result.status, 0);
      assert.equal(result.events.filter(e => e.name === 'docker' && e.args.includes('exec') && e.args.includes(service)).length, 30);
      assert.deepEqual(result.events.filter(e => e.name === 'sleep').map(e => e.args), Array.from({ length: 29 }, () => ['2']));
      assert.equal(result.events.some(e => e.args.includes('logs') || e.name === 'curl'), false);
    });
  }
  for (const env of [{ CURL_FAIL: '1' }, { HTTP_STATUS: '302' }, { HTTP_STATUS: '503' }]) {
    test(`${mode} refuses failed or redirected public health (${JSON.stringify(env)})`, t => {
      const result = fixture(t).run(mode, {}, env);
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stdout, /Deployed release|Rolled back/);
    });
  }
}

test('deploy requires the checked-out SHA', t => noEffects(fixture(t).run('deploy', { RELEASE_SHA: previous })));
for (const migration of [
  'postgresql://runtime:changed@db.example.test/tappix?sslmode=verify-full',
  'postgresql://%72untime:synthetic@db.example.test:5432/tappix?sslmode=verify-full',
  'postgresql://migrator:synthetic@db.example.test/tappix?sslmode=verify-full&user=runtime',
  'postgresql://migrator:synthetic@other.example.test/tappix?sslmode=verify-full',
  'postgresql://migrator:synthetic@db.example.test/other?sslmode=verify-full',
  'postgresql://migrator:synthetic@db.example.test:5433/tappix?sslmode=verify-full',
]) {
  test(`deploy rejects ambiguous, shared-role or wrong-target migration URI ${migration}`, t => {
    noEffects(fixture(t).run('deploy', {}, { MIGRATION_DATABASE_URL: migration }));
  });
}
for (const mode of ['deploy', 'rollback']) {
  for (const database of [
    'postgresql://db.example.test/tappix?sslmode=verify-full',
    'postgresql://runtime:synthetic@db.example.test/tappix?sslmode=verify-full&%75ser=admin',
    'postgresql://runtime:synthetic@db.example.test/tappix?sslmode=verify-full&host=other',
    'postgresql://runtime:synthetic@db.example.test/tappix?sslmode=verify-full&service=admin',
  ]) {
    test(`${mode} rejects an implicit or overridden database identity ${database}`, t => {
      noEffects(fixture(t).run(mode, { DATABASE_URL: database }));
    });
  }
}
test('deploy accepts distinct roles with equivalent explicit target and TLS options', t => {
  const result = fixture(t).run('deploy', {}, {
    MIGRATION_DATABASE_URL: 'postgresql://%6digrator:synthetic@db.example.test:5432/%74appix?application_name=migration&sslmode=verify-full',
  });
  assert.equal(result.status, 0, result.stderr);
});
test('rollback requires schema compatibility confirmation', t => noEffects(fixture(t).run('rollback', {}, { CONFIRM_ROLLBACK: '' })));
test('rollback refuses a pre-MFA-epoch release before any external side effect', t => {
  const result = fixture(t).run('rollback', {}, { PRE_EPOCH_RELEASE: '1' });
  noEffects(result);
  assert.match(result.stderr, /MFA session revocation/);
});
test('rollback refuses a pre-company-epoch release before any external side effect', t => {
  const result = fixture(t).run('rollback', {}, { PRE_COMPANY_EPOCH_RELEASE: '1' });
  noEffects(result);
  assert.match(result.stderr, /company session revocation/);
});
for (const migration of ['', 'postgresql://runtime:synthetic@db.example.test/tappix?sslmode=verify-full', 'postgresql://migrator@db/tappix?sslmode=require']) {
  test(`deploy refuses missing, shared, or insecure migration credentials (${migration})`, t => noEffects(fixture(t).run('deploy', {}, { MIGRATION_DATABASE_URL: migration })));
}
test('failed migration never starts containers', t => {
  const result = fixture(t).run('deploy', {}, { MIGRATION_FAIL: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(result.events.some(e => e.args.includes('up')), false);
});

test('immutable release and rollback use selected env, previous images, and health checks', t => {
  const { root, run } = fixture(t);
  const deployed = run('deploy', {}, {}, 'current release.env');
  assert.equal(deployed.status, 0, deployed.stderr);
  const actions = deployed.events.filter(e => e.name !== 'git');
  assert.ok(actions.findIndex(e => e.name === 'network-check') < actions.findIndex(e => e.args.includes('pull')));
  assert.ok(actions.findIndex(e => e.args.includes('pull')) < actions.findIndex(e => e.name === 'migrate'));
  assert.ok(actions.findIndex(e => e.name === 'migrate') < actions.findIndex(e => e.args.includes('up')));
  rmSync(join(root, 'events.jsonl'));
  const oldWeb = `registry.example.test/tappix/web@sha256:${'d'.repeat(64)}`;
  const oldAPI = `registry.example.test/tappix/api@sha256:${'e'.repeat(64)}`;
  const rolled = run('rollback', { TAPPIX_WEB_IMAGE: oldWeb, TAPPIX_API_IMAGE: oldAPI }, {
    TAPPIX_WEB_IMAGE: web, TAPPIX_API_IMAGE: api, RELEASE_SHA: current, TAPPIX_PRODUCTION_ENV_FILE: '/wrong.env',
  }, 'previous release.env');
  assert.equal(rolled.status, 0, rolled.stderr);
  for (const [result, filename, expectedWeb, expectedAPI, sha] of [
    [deployed, './current release.env', web, api, current], [rolled, './previous release.env', oldWeb, oldAPI, previous],
  ]) {
    for (const event of result.events.filter(e => ['docker', 'migrate'].includes(e.name))) {
      assert.equal(event.envFile, filename);
      assert.equal(event.web, expectedWeb);
      assert.equal(event.api, expectedAPI);
      assert.equal(event.sha, sha);
      if (event.name === 'docker') assert.deepEqual(event.args.slice(0, 5), ['compose', '--env-file', filename, '-f', 'docker-compose.production.yml']);
    }
    const starts = result.events.filter(e => e.args.includes('up'));
    assert.ok(starts.length > 0);
    for (const event of starts) {
      assert.ok(event.args.includes('--no-build'));
      assert.equal(event.args[event.args.indexOf('--pull') + 1], 'never');
    }
    for (const service of ['api', 'web']) assert.ok(result.events.some(e => e.args.includes('exec') && e.args.includes(service)));
    const probes = result.events.filter(e => e.name === 'curl');
    assert.deepEqual(probes.map(e => e.args.at(-1)), ['https://app.example.test/health', 'https://app.example.test/login']);
    for (const probe of probes) {
      assert.equal(probe.args[0], '--disable');
      assert.ok(probe.args.includes('--max-time'));
      assert.ok(probe.args.includes('/dev/null'));
    }
  }
  assert.equal(rolled.events.some(e => e.name === 'migrate' || e.args.includes('down')), false);
  const starts = rolled.events.filter(e => e.args.includes('up'));
  assert.equal(starts.length, 1);
  assert.ok(starts[0].args.includes('--no-deps'));
  assert.deepEqual(starts[0].args.slice(-2), ['api', 'web']);
  assert.match(readFileSync('docker-compose.production.yml', 'utf8'), /env_file: \$\{TAPPIX_PRODUCTION_ENV_FILE:-\.env.production\}/);
});
