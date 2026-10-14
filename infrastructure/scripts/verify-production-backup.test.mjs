import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { verifyArchive, restoreContainerArgs, assertSnapshot } from './verify-production-backup.mjs';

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
