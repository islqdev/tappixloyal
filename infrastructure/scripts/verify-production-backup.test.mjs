import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { verifyArchive, restoreContainerArgs, assertSnapshot } from './verify-production-backup.mjs';

function restoreFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-restore-regression-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const work = join(dir, 'tmp');
  mkdirSync(work);
  symlinkSync(process.execPath, join(dir, 'node'));
  const archive = join(dir, 'fixture.sql.gz');
  const content = gzipSync('CREATE TABLE synthetic_fixture(id integer);');
  writeFileSync(archive, content);
  writeFileSync(`${archive}.sha256`, createHash('sha256').update(content).digest('hex'));
  const log = join(dir, 'docker.jsonl');
  writeFileSync(join(dir, 'docker'), `#!${process.execPath}
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify(args) + '\\n');
    const interrupt = phase => {
      if (process.env.CANCEL_PHASE === phase) process.kill(process.ppid, process.env.CANCEL_SIGNAL);
    };
    if (args[0] === 'compose') {
      if (args.includes('psql') && args.includes('-Atc')) console.log('1');
      else process.stdin.resume();
    } else if (args[0] === 'run') {
      const mount = args[args.indexOf('--mount') + 1];
      const root = mount.split('source=')[1].split(',target=')[0] + '/new';
      fs.mkdirSync(root + '/uploads', { recursive: true });
      fs.writeFileSync(root + '/manifest.json', JSON.stringify({migration: 54, files: []}));
      fs.writeFileSync(root + '/database.dump', 'synthetic dump');
      fs.writeFileSync(root + '/uploads/plaintext', 'synthetic upload');
      interrupt('extract');
    } else if (args[0] === 'ps') {
      console.log(args[args.indexOf('--filter') + 1].slice('name=^/'.length, -1));
    } else if (args[0] === 'inspect') {
      console.log(args.at(-1));
    } else if (args[0] === 'rm') {
      if (process.env.FAIL_DATABASE_CLEANUP && args.includes('--volumes')) process.exit(1);
    } else if (['create', 'start', 'cp'].includes(args[0])) {
    } else if (args[0] === 'exec') {
      if (args.includes('pg_isready')) {
        interrupt('ready');
        if (process.env.CANCEL_PHASE === 'ready') process.exit(1);
        console.log('accepting connections');
      } else if (args.includes('pg_restore') || args.includes('sh')) {
        if (process.env.FAIL_RESTORE) process.exit(1);
      } else {
        const sql = args.at(-1);
        if (sql.startsWith('COPY')) { interrupt('fingerprint'); console.log('{}'); }
        else if (sql.includes('schema_migrations')) console.log('54');
        else if (sql.includes('json_agg')) console.log('[]');
        else if (sql.includes('JOIN public.')) console.log('0');
        else console.log('1');
      }
    } else process.exit(2);
  `, { mode: 0o755 });
  const env = { PATH: `${dir}:/usr/bin:/bin`, TMPDIR: work, FAKE_DOCKER_LOG: log,
    TAPPIX_BACKUP_IMAGE: 'sha256:' + 'a'.repeat(64) };
  const run = (script, overrides = {}) => spawnSync(script.endsWith('.sh') ? '/bin/sh' : process.execPath,
    [`infrastructure/scripts/${script}`, archive], {
      env: { ...env, ...overrides }, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
    });
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  return { dir, work, archive, run, calls };
}

test('legacy SQL verifier executes only inside a disposable network-none container', t => {
  const f = restoreFixture(t);
  const result = f.run('verify-backup.sh');
  assert.equal(result.status, 0, result.stderr);
  const calls = f.calls();
  assert.ok(!calls.some(args => args.includes('compose')), 'must never access the source Compose cluster');
  const create = calls.find(args => args[0] === 'create');
  assert.ok(create, 'must create a disposable restore container');
  assert.equal(create[create.indexOf('--network') + 1], 'none');
  assert.ok(!create.some(arg => /publish|type=bind/.test(arg)));
  const name = create[create.indexOf('--name') + 1];
  assert.ok(calls.filter(args => args[0] === 'exec').every(args => args[1] === name));
  assert.ok(calls.some(args => args[0] === 'exec' && args.some(arg => arg.includes('gzip -dc') && arg.includes('ON_ERROR_STOP=1'))));
  assert.deepEqual(calls.at(-1), ['rm', '--force', '--volumes', name]);
});

test('legacy SQL restore failure removes the disposable container', t => {
  const f = restoreFixture(t);
  const result = f.run('verify-backup.sh', { FAIL_RESTORE: '1' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(f.calls().at(-1)[0], 'rm');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  for (const phase of ['extract', 'ready', 'fingerprint']) {
    test(`full restore ${signal} during ${phase} removes plaintext and owned containers`, t => {
      const f = restoreFixture(t);
      const result = f.run('verify-full-backup.mjs', { CANCEL_SIGNAL: signal, CANCEL_PHASE: phase });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.equal(result.status, signal === 'SIGINT' ? 130 : 143, result.stderr);
      assert.deepEqual(readdirSync(f.work), [], 'extracted database and uploads must be removed');
      const calls = f.calls();
      for (const args of calls.filter(args => ['run', 'create'].includes(args[0]))) {
        const name = args[args.indexOf('--name') + 1];
        assert.ok(calls.some(call => call[0] === 'rm' && call.includes(name)), `cleanup missing for ${name}`);
      }
    });
  }
}

test('full restore removes plaintext even when database container cleanup fails', t => {
  const f = restoreFixture(t);
  const result = f.run('verify-full-backup.mjs', {
    CANCEL_SIGNAL: 'SIGTERM', CANCEL_PHASE: 'ready', FAIL_DATABASE_CLEANUP: '1',
  });
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.deepEqual(readdirSync(f.work), []);
});

test('backup checksum is required and verified before Docker starts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-backup-test-'));
  try {
    const archive = join(dir, 'copy.dump');
    writeFileSync(archive, 'fixture');
    await assert.rejects(verifyArchive(archive), /checksum/i);
    writeFileSync(`${archive}.sha256`, `${'0'.repeat(64)}  old/path.dump\n`);
    await assert.rejects(verifyArchive(archive), /checksum/i);
    writeFileSync(`${archive}.sha256`, `${createHash('sha256').update('fixture').digest('hex')}  old/path.dump\n`);
    assert.equal(await verifyArchive(archive), realpathSync(archive));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('restore cannot target an existing database or expose a port', () => {
  const args = restoreContainerArgs('owned-run', 'random-test-password');
  assert.equal(args[args.indexOf('--network') + 1], 'none');
  assert.ok(args.includes('--tmpfs'));
  assert.ok(!args.some(arg => /publish|DATABASE_URL|host\.docker|\/var\/run\/docker/.test(arg)));
  assert.ok(!args.includes('--volume'));
});

test('matching counts with changed card contents fails verification', () => {
  const expected = { migrations: '000052', tables: { customers: { count: 2, sha256: 'abc' } } };
  assert.doesNotThrow(() => assertSnapshot(expected, structuredClone(expected)));
  assert.throws(() => assertSnapshot(expected, { ...expected, tables: { customers: { count: 2, sha256: 'def' } } }), /differ/i);
});

test('restore fingerprints include bonus ledger, wheel history and file metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-backup-coverage-'));
  try {
    writeFileSync(join(dir, 'docker'), `#!${process.execPath}
      const sql = process.argv.at(-1);
      if (sql.includes('schema_migrations')) console.log('000053');
      else if (sql.includes('JOIN public.')) console.log('0');
      else if (sql.startsWith('SELECT count')) console.log('1');
      else if (sql.startsWith('COPY')) console.log(JSON.stringify({fixture: sql}));
      else process.exit(2);
    `, { mode: 0o755 });
    const runner = `import { databaseSnapshot } from ${JSON.stringify(new URL('./verify-production-backup.mjs', import.meta.url).href)};
      console.log(JSON.stringify(await databaseSnapshot('fixture','fixture','fixture')));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', runner], {
      encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const snapshot = JSON.parse(result.stdout);
    for (const table of ['bonus_ledger', 'customer_wheel_spins', 'files']) {
      assert.ok(snapshot.tables[table], `${table} missing from restore verification`);
      assert.equal(snapshot.tables[table].count, 1);
      assert.match(snapshot.tables[table].sha256, /^[a-f0-9]{64}$/);
      const altered = structuredClone(snapshot);
      altered.tables[table].sha256 = '0'.repeat(64);
      assert.throws(() => assertSnapshot(snapshot, altered), /differ/i);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('legacy external restore target is refused before touching Docker', () => {
  const result = spawnSync(process.execPath, ['infrastructure/scripts/verify-production-backup.mjs', 'missing.dump'], {
    encoding: 'utf8', env: { ...process.env, RESTORE_TEST_DATABASE_URL: 'postgres://private-fixture/production', PATH: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /External restore targets are no longer accepted/);
  assert.ok(!result.stderr.includes('private-fixture'));
});

test('failed create acknowledgement still discovers and removes the owned container', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-backup-create-failure-'));
  try {
    const archive = join(dir, 'copy.dump');
    const log = join(dir, 'docker.jsonl');
    const state = join(dir, 'owned.json');
    writeFileSync(archive, 'fixture');
    writeFileSync(`${archive}.sha256`, `${createHash('sha256').update('fixture').digest('hex')}  copy.dump\n`);
    const fakeDocker = `#!${process.execPath}
      const assert = require('node:assert/strict');
      const { appendFileSync, writeFileSync, readFileSync, unlinkSync } = require('node:fs');
      const args = process.argv.slice(2);
      appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify(args) + '\\n');
      if (args[0] === 'create') {
        writeFileSync(process.env.FAKE_DOCKER_STATE, JSON.stringify({
          name: args[args.indexOf('--name') + 1],
          label: args[args.indexOf('--label') + 1],
        }));
        process.exit(1);
      }
      const owned = JSON.parse(readFileSync(process.env.FAKE_DOCKER_STATE, 'utf8'));
      if (args[0] === 'ps') {
        const filter = args[args.indexOf('--filter') + 1];
        assert.ok([ 'name=^/' + owned.name + '$', 'name=^' + owned.name + '$' ].includes(filter));
        assert.ok(args.includes('--all') || args.includes('-a') || args.includes('-aq'));
        console.log(args.includes('{{.Names}}') ? owned.name : 'fake-owned-container-id');
      } else if (args[0] === 'inspect') {
        assert.equal(args.at(-1), owned.name);
        assert.equal(args[args.indexOf('--format') + 1], '{{index .Config.Labels "tappix.qa.backup-restore"}}');
        console.log(owned.label.slice('tappix.qa.backup-restore='.length));
      } else if (args[0] === 'rm') {
        assert.deepEqual(args, ['rm', '--force', '--volumes', owned.name]);
        unlinkSync(process.env.FAKE_DOCKER_STATE);
      } else {
        process.exit(2);
      }
    `;
    writeFileSync(join(dir, 'docker'), fakeDocker, { mode: 0o755 });
    const result = spawnSync(process.execPath, ['infrastructure/scripts/verify-production-backup.mjs', archive], {
      encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL',
      env: { ...process.env, PATH: dir, FAKE_DOCKER_LOG: log, FAKE_DOCKER_STATE: state, RESTORE_TEST_DATABASE_URL: '' },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr.trim(), 'Backup verification Docker create failed.');
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(calls.map(call => call[0]), ['create', 'ps', 'inspect', 'rm']);
    const name = calls[0][calls[0].indexOf('--name') + 1];
    assert.match(name, /^tappix-restore-[0-9a-f-]{36}$/);
    assert.ok(calls[0].includes(`tappix.qa.backup-restore=${name}`));
    assert.equal(existsSync(state), false, 'owned container must be removed despite the create error');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`main-first ${signal} handler removes the owned restore container before exiting`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'tappix-backup-cancel-'));
    try {
      const archive = join(dir, 'copy.dump');
      const log = join(dir, 'docker.jsonl');
      writeFileSync(archive, 'fixture');
      writeFileSync(`${archive}.sha256`, `${createHash('sha256').update('fixture').digest('hex')}  copy.dump\n`);
      const fakeDocker = `#!${process.execPath}
        const { appendFileSync } = require('node:fs');
        const args = process.argv.slice(2);
        appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify(args) + '\\n');
        if (args[0] === 'create' || args[0] === 'start' || args[0] === 'rm') {
          process.exit(0);
        }
        if (args[0] === 'ps') {
          console.log(args[args.indexOf('--filter') + 1].slice('name=^/'.length, -1));
          process.exit(0);
        }
        if (args[0] === 'inspect') {
          console.log(args.at(-1));
          process.exit(0);
        }
        if (args[0] === 'exec' && args[2] === 'pg_isready') {
          process.kill(process.ppid, process.env.CANCEL_SIGNAL);
          process.exit(1);
        }
        process.exit(2);
      `;
      writeFileSync(join(dir, 'docker'), fakeDocker, { mode: 0o755 });
      const runner = `
        import { appendFileSync } from 'node:fs';
        import { verifyBackup } from ${JSON.stringify(new URL('./verify-production-backup.mjs', import.meta.url).href)};
        const record = event => appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify([event]) + '\\n');
        let restoreCleanup;
        // Match the launch runner: its earlier handler exits before verifier listeners run.
        process.once(process.env.CANCEL_SIGNAL, () => {
          record('main-signal');
          try { restoreCleanup?.(); }
          finally { record('main-exit'); process.exit(130); }
        });
        await verifyBackup(process.argv[1], undefined, {
          registerCleanup: cleanup => { restoreCleanup = cleanup; },
        });
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', runner, archive], {
        encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL',
        env: { ...process.env, PATH: dir, FAKE_DOCKER_LOG: log, CANCEL_SIGNAL: signal },
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.equal(result.status, 130, result.stderr);
      assert.equal(result.stderr, '');
      const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const create = calls[0];
      const name = create[create.indexOf('--name') + 1];
      assert.match(name, /^tappix-restore-[0-9a-f-]{36}$/);
      assert.ok(create.includes(`tappix.qa.backup-restore=${name}`));
      assert.deepEqual(calls.map(call => call[0]), ['create', 'start', 'exec', 'main-signal', 'ps', 'inspect', 'rm', 'main-exit']);
      assert.equal(calls[2][1], name);
      assert.deepEqual(calls[4], ['ps', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}']);
      assert.deepEqual(calls[5], ['inspect', '--format', '{{index .Config.Labels "tappix.qa.backup-restore"}}', name]);
      assert.deepEqual(calls[6], ['rm', '--force', '--volumes', name]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
