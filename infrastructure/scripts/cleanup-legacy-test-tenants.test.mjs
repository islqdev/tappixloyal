import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const container = process.env.CLEANUP_REHEARSAL_CONTAINER;
const backup = process.env.CLEANUP_REHEARSAL_BACKUP;
const sql = readFileSync(new URL('./cleanup-legacy-test-tenants-20261012.sql', import.meta.url), 'utf8');
const enabled = Boolean(container && backup);
if (enabled) {
  assert.match(container, /^tappix-cleanup-check-[0-9]+$/);
  const config = JSON.parse(execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0];
  assert.equal(config.HostConfig.NetworkMode, 'none', 'Rehearsal DB must be network-isolated');
}

function psql(db, input, approved = true) {
  return execFileSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', db,
    '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', ...(approved ? ['-v', 'approved_local_cleanup=1'] : [])],
  { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

async function fixture(t) {
  const db = `cleanup_test_${randomUUID().replaceAll('-', '')}`;
  psql('postgres', `CREATE DATABASE ${db};`);
  t.after(() => psql('postgres', `DROP DATABASE ${db} WITH (FORCE);`));
  execFileSync('docker', ['exec', '-i', container, 'pg_restore', '-U', 'postgres', '-d', db,
    '--no-owner', '--no-acl', '--exit-on-error'], { input: readFileSync(backup), stdio: ['pipe', 'pipe', 'pipe'] });
  return db;
}

test('legacy cleanup removes only the inventoried tenants and verifies every retained table', { skip: !enabled }, async t => {
  const db = await fixture(t);
  assert.match(psql(db, sql), /companies\|151/);
  assert.equal(psql(db, 'SELECT count(*) FROM companies;').trim(), '3');
  assert.equal(psql(db, "SELECT count(*) FROM users WHERE role='super_admin';").trim(), '1');
  assert.throws(() => psql(db, sql), /Expected exactly 151/);
  assert.equal(psql(db, 'SELECT count(*) FROM companies;').trim(), '3');
});

test('legacy cleanup refuses a changed inventory and rolls back', { skip: !enabled }, async t => {
  const db = await fixture(t);
  psql(db, "UPDATE companies SET name='Retained company' WHERE id='91000000-0000-0000-0000-000000000001';");
  assert.throws(() => psql(db, sql), /Expected exactly 151/);
  assert.equal(psql(db, 'SELECT count(*) FROM companies;').trim(), '154');
});

test('legacy cleanup rolls back if cascading deletion touches a retained company', { skip: !enabled }, async t => {
  const db = await fixture(t);
  psql(db, `INSERT INTO company_memberships(company_id,user_id,role,status)
    SELECT '10000000-0000-0000-0000-000000000001',u.id,'staff','active'
    FROM users u JOIN companies c ON c.id=u.company_id WHERE c.name='Staff Mode QA' LIMIT 1;`);
  assert.throws(() => psql(db, sql), /Retained rows changed in company_memberships/);
  assert.equal(psql(db, 'SELECT count(*) FROM companies;').trim(), '154');
});

test('legacy cleanup requires explicit opt-in', { skip: !enabled }, async t => {
  const db = await fixture(t);
  assert.throws(() => psql(db, sql, false));
  assert.equal(psql(db, 'SELECT count(*) FROM companies;').trim(), '154');
});
