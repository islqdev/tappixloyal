import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

test('production database guard rejects local fixtures without changing the database', async t => {
  const guard = readFileSync('infrastructure/scripts/production-preflight.sql', 'utf8');
  const name = `tappix-preflight-test-${randomUUID()}`;
  function docker(args, input) {
    return spawnSync('docker', args, { input, encoding: 'utf8', timeout: 60000 });
  }
  const started = docker(['run', '-d', '--name', name, '--network=none', '--tmpfs', '/var/lib/postgresql/data',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=preflight', 'postgres:17-alpine']);
  assert.equal(started.status, 0, started.stderr);
  t.after(() => docker(['rm', '-f', name]));
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (docker(['exec', name, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'preflight', '-Atqc', 'SELECT 1']).status === 0) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(ready, 'isolated PostgreSQL did not start');
  const sql = input => docker(['exec', '-i', '-e', 'DATABASE_URL=postgresql://postgres@127.0.0.1/preflight', name,
    'sh', '-c', 'exec psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 "$@"', 'sh', '-Atq'], input);
  function setup(input) { const result = sql(input); assert.equal(result.status, 0, result.stderr); }
  function check(blocked, reason) {
    const result = sql(guard);
    assert.equal(result.status === 0, !blocked, result.stderr);
    if (blocked) assert.match(result.stderr, reason);
  }
  check(false);
  assert.equal(sql("SELECT count(*) FROM pg_tables WHERE schemaname='public';").stdout.trim(), '0');
  setup('CREATE TABLE companies(id uuid PRIMARY KEY);');
  check(true, /untracked legacy schema/);
  setup('CREATE TABLE schema_migrations(version text); CREATE TABLE users(id uuid PRIMARY KEY);');
  check(false);
  for (const id of ['10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'de000001-0000-4000-8000-000000000001']) {
    setup(`INSERT INTO companies VALUES ('${id}');`);
    check(true, /demo company/);
    assert.equal(sql('SELECT count(*) FROM companies;').stdout.trim(), '1', 'guard must not delete fixtures');
    setup('TRUNCATE companies;');
  }
  for (const suffix of ['001', '002', '099']) {
    setup(`INSERT INTO users VALUES ('30000000-0000-0000-0000-000000000${suffix}');`);
    check(true, /demo account/);
    setup('TRUNCATE users;');
  }
  setup(`INSERT INTO companies VALUES ('${randomUUID()}'); INSERT INTO users VALUES ('${randomUUID()}');`);
  check(false);
  setup('CREATE ROLE restricted; GRANT USAGE ON SCHEMA public TO restricted; GRANT SELECT ON ALL TABLES IN SCHEMA public TO restricted; ALTER TABLE users ENABLE ROW LEVEL SECURITY;');
  const restricted = sql(`SET ROLE restricted;\n${guard}`);
  assert.notEqual(restricted.status, 0, 'RLS must not silently hide demo accounts');
  assert.match(restricted.stderr, /row-level security/);
});
