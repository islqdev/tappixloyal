import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { disposablePostgres, postgresTestBin } from './postgres-script-test-cluster.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-restore-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const work = join(dir, 'work');
  mkdirSync(work);
  const archive = join(dir, 'synthetic archive.sql.gz');
  const log = join(dir, 'docker.json');
  symlinkSync(process.execPath, join(dir, 'node'));
  writeFileSync(join(dir, 'docker'), `#!${process.execPath}
    const fs = require('node:fs');
    fs.writeFileSync(process.env.TEST_LOG, JSON.stringify({
      args: process.argv.slice(2), input: fs.readFileSync(0, 'utf8'),
      modes: fs.readdirSync(process.env.TMPDIR).map(name => {
        const path = process.env.TMPDIR + '/' + name;
        return { directory: fs.statSync(path).mode & 511,
          files: fs.readdirSync(path).map(file => fs.statSync(path + '/' + file).mode & 511) };
      }),
    }));
    if (process.env.TEST_FAIL) {
      console.error('synthetic-private-row');
      process.exit(3);
    }
  `, { mode: 0o755 });
  const writeArchive = (bytes = gzipSync('CREATE TABLE synthetic_fixture(id integer);\n')) => {
    writeFileSync(archive, bytes);
    writeFileSync(`${archive}.sha256`, `${createHash('sha256').update(bytes).digest('hex')}  old/location.sql.gz\n`);
  };
  writeArchive();
  const run = (env = {}) => spawnSync('/bin/sh', ['infrastructure/scripts/restore-postgres.sh', archive], {
    env: { PATH: `${dir}:/usr/bin:/bin:/sbin`, TMPDIR: work, TEST_LOG: log,
      CONFIRM_RESTORE: 'tappix', ...env }, encoding: 'utf8', timeout: 15000,
  });
  return { dir, archive, work, run, writeArchive,
    calls: () => existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : null };
}

for (const kind of ['missing checksum', 'malformed checksum', 'checksum mismatch', 'truncated gzip', 'bad gzip CRC']) {
  test(`restore rejects ${kind} without invoking Docker`, t => {
    const f = fixture(t);
    if (kind === 'missing checksum') rmSync(`${f.archive}.sha256`);
    if (kind === 'malformed checksum') writeFileSync(`${f.archive}.sha256`, 'invalid');
    if (kind === 'checksum mismatch') writeFileSync(`${f.archive}.sha256`, '0'.repeat(64));
    if (kind === 'truncated gzip') f.writeArchive(readFileSync(f.archive).subarray(0, -5));
    if (kind === 'bad gzip CRC') {
      const bytes = readFileSync(f.archive);
      bytes[bytes.length - 8] ^= 0xff;
      f.writeArchive(bytes);
    }
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.equal(f.calls(), null, 'must not touch the database before verification completes');
    assert.deepEqual(readdirSync(f.work), []);
  });
}

test('restore requires explicit confirmation', t => {
  const f = fixture(t);
  assert.notEqual(f.run({ CONFIRM_RESTORE: '' }).status, 0);
  assert.equal(f.calls(), null);
});

test('verified SQL is staged privately and restored in one noninteractive transaction', t => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const call = f.calls();
  assert.equal(call.input, 'CREATE TABLE synthetic_fixture(id integer);\n');
  assert.ok(call.args.includes('--single-transaction'));
  assert.ok(call.args.includes('-X'));
  assert.ok(call.args.includes('--no-password'));
  assert.ok(call.args.includes('ON_ERROR_STOP=1'));
  assert.equal(call.args[call.args.indexOf('--file') + 1], '-');
  assert.equal(call.modes.length, 1);
  assert.equal(call.modes[0].directory, 0o700);
  assert.ok(call.modes[0].files.every(mode => mode === 0o600));
  assert.deepEqual(readdirSync(f.work), []);
});

test('SQL failure is reported without database contents and removes staged plaintext', t => {
  const f = fixture(t);
  const result = f.run({ TEST_FAIL: '1' });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic-private-row/);
  assert.deepEqual(readdirSync(f.work), []);
});

test('real PostgreSQL rolls back failed SQL and restores a genuine pg_dump', { skip: !postgresTestBin }, t => {
  const f = fixture(t);
  const pg = disposablePostgres(t);
  pg.installDockerAdapter(f.dir);
  const target = { POSTGRES_USER: 'fixture', POSTGRES_DB: 'postgres' };
  pg.query("CREATE TABLE synthetic_fixture(id integer PRIMARY KEY, value text); INSERT INTO synthetic_fixture VALUES (1, 'original');");
  for (const failure of ['SELECT missing_column FROM synthetic_fixture;', 'VACUUM synthetic_fixture;']) {
    f.writeArchive(gzipSync(`DROP TABLE synthetic_fixture;
      CREATE TABLE synthetic_fixture(id integer PRIMARY KEY, value text);
      INSERT INTO synthetic_fixture VALUES (2, 'replacement');
      ${failure}\n`));
    assert.notEqual(f.run(target).status, 0);
    assert.equal(pg.query('SELECT id, value FROM synthetic_fixture;'), '1|original');
    assert.deepEqual(readdirSync(f.work), []);
  }
  const dump = pg.dump();
  pg.query("UPDATE synthetic_fixture SET value = 'changed';");
  f.writeArchive(gzipSync(dump));
  assert.equal(f.run(target).status, 0);
  assert.equal(pg.query('SELECT id, value FROM synthetic_fixture;'), '1|original');
  assert.deepEqual(readdirSync(f.work), []);
});
