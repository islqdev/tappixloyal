import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { disposablePostgres, postgresTestBin } from './postgres-script-test-cluster.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-bootstrap-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'docker.json');
  symlinkSync(process.execPath, join(dir, 'node'));
  writeFileSync(join(dir, 'docker'), `#!${process.execPath}
    const fs = require('node:fs');
    fs.writeFileSync(process.env.TEST_LOG, JSON.stringify({
      args: process.argv.slice(2), input: fs.readFileSync(0, 'utf8'), env: process.env,
    }));
    if (process.env.TEST_FAIL) {
      console.log(process.env.BOOTSTRAP_ADMIN_PASSWORD);
      console.error(process.env.PGPASSWORD || process.env.DATABASE_URL);
      process.exit(1);
    }
  `, { mode: 0o755 });
  const env = { PATH: `${dir}:/usr/bin:/bin`, TEST_LOG: log, APP_ENV: 'production',
    DATABASE_URL: 'postgres://fixture:synthetic%3Aconnection%27value@db.invalid/app?sslmode=verify-full',
    BOOTSTRAP_ADMIN_EMAIL: 'Synthetic@example.invalid',
    BOOTSTRAP_ADMIN_PASSWORD: "synthetic'\\password\nwith spaces $()",
  };
  const run = (overrides = {}, trace = false) => spawnSync('/bin/sh',
    [...(trace ? ['-x'] : []), 'infrastructure/scripts/bootstrap-superadmin.sh'], {
      env: { ...env, ...overrides }, encoding: 'utf8', timeout: 15000,
    });
  return { dir, env, run, calls: () => existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : null };
}

test('real PostgreSQL preserves literal bootstrap credentials and the single-use guard', { skip: !postgresTestBin }, t => {
  const f = fixture(t);
  const pg = disposablePostgres(t);
  pg.installDockerAdapter(f.dir);
  pg.query(`CREATE EXTENSION pgcrypto;
    CREATE TABLE users(first_name text, last_name text, email text, password_hash text,
      role text, status text, deleted_at timestamptz);`);
  const email = "synthetic'\\email@example.invalid";
  assert.equal(f.run({ BOOTSTRAP_ADMIN_EMAIL: email }).status, 0);
  const matched = pg.query(`\\getenv expected_password BOOTSTRAP_ADMIN_PASSWORD
    \\getenv expected_email BOOTSTRAP_ADMIN_EMAIL
    SELECT count(*) FROM users WHERE email = lower(:'expected_email')
      AND password_hash = crypt(:'expected_password', password_hash)
      AND role = 'super_admin' AND status = 'active';`, {
    BOOTSTRAP_ADMIN_EMAIL: email, BOOTSTRAP_ADMIN_PASSWORD: f.env.BOOTSTRAP_ADMIN_PASSWORD,
  });
  assert.equal(matched, '1', 'literal credentials did not survive bootstrap');
  assert.notEqual(f.run().status, 0, 'second bootstrap must fail');
  assert.equal(pg.query('SELECT count(*) FROM users;'), '1');
});

test('bootstrap keeps credentials out of argv and passes values literally through the environment', t => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0);
  const call = f.calls();
  for (const secret of [f.env.DATABASE_URL, f.env.BOOTSTRAP_ADMIN_PASSWORD, 'synthetic:connection\'value']) {
    assert.ok(!call.args.some(arg => arg.includes(secret)), 'credential disclosed in argv');
    assert.ok(!(result.stdout + result.stderr).includes(secret), 'credential disclosed in output');
  }
  assert.ok(call.env.BOOTSTRAP_ADMIN_PASSWORD === f.env.BOOTSTRAP_ADMIN_PASSWORD);
  assert.ok(call.env.PGPASSWORD === "synthetic:connection'value");
  assert.equal(call.env.PGSSLMODE, 'verify-full');
  assert.equal(call.env.DATABASE_URL, undefined);
  assert.match(call.input, /\\getenv admin_password BOOTSTRAP_ADMIN_PASSWORD/);
  assert.match(call.input, /crypt\(:'admin_password'/);
  assert.ok(call.args.includes('-X'));
  assert.ok(call.args.includes('--no-password'));
  assert.ok(call.args.includes('--single-transaction'));
});

test('bootstrap disables inherited tracing and suppresses credential-bearing database errors', t => {
  const f = fixture(t);
  const result = f.run({ TEST_FAIL: '1' }, true);
  assert.notEqual(result.status, 0);
  for (const secret of [f.env.DATABASE_URL, f.env.BOOTSTRAP_ADMIN_PASSWORD, "synthetic:connection'value"]) {
    assert.ok(!(result.stdout + result.stderr).includes(secret), 'credential disclosed in output');
  }
  assert.doesNotMatch(result.stdout, /superadmin created/);
});

for (const [name, overrides] of [
  ['non-production', { APP_ENV: 'development' }],
  ['missing email', { BOOTSTRAP_ADMIN_EMAIL: '' }],
  ['missing password', { BOOTSTRAP_ADMIN_PASSWORD: '' }],
  ['short password', { BOOTSTRAP_ADMIN_PASSWORD: 'synthetic-short' }],
  ['placeholder', { BOOTSTRAP_ADMIN_PASSWORD: 'synthetic-changeme-password' }],
  ['unverified TLS', { DATABASE_URL: 'postgres://fixture:synthetic@db.invalid/app?sslmode=require' }],
  ['duplicate TLS mode', { DATABASE_URL: 'postgres://fixture:synthetic@db.invalid/app?sslmode=verify-full&sslmode=disable' }],
]) {
  test(`bootstrap rejects ${name} before Docker`, t => {
    const f = fixture(t);
    assert.notEqual(f.run(overrides).status, 0);
    assert.equal(f.calls(), null);
  });
}
