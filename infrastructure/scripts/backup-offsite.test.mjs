import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, symlinkSync, readdirSync, existsSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { validateRepository, readConfig, databaseEnvironment } from './backup-offsite.mjs';

const script = resolve('infrastructure/scripts/backup-production.sh');
const helper = resolve('infrastructure/scripts/backup-offsite.mjs');
const remote = 's3:https://8.8.8.8/disposable-fixture';
const lookup = async () => [{ address: '8.8.8.8', family: 4 }];

test('scheduled backup refuses missing external storage instead of reporting local success', t => {
 const f=fixture(t);f.env.BACKUP_REQUIRE_OFFSITE='true';delete f.env.BACKUP_OFFSITE_ENV_FILE;
 const result=f.run();assert.notEqual(result.status,0);assert.equal(f.calls().length,0);
});

test('full backup requires a configured image and existing owned upload volume', t => {
 const f=fixture(t);delete f.env.BACKUP_OFFSITE_ENV_FILE;f.env.BACKUP_SCOPE='full';
 const result=f.run();assert.notEqual(result.status,0);assert.equal(readdirSync(f.backup).length,0);
});

test('full backup uploads a bundle, passes secrets only in environment, and mounts uploads read-only', t => {
 const f=fixture(t);f.env.BACKUP_SCOPE='full';f.env.TAPPIX_BACKUP_IMAGE='sha256:'+'a'.repeat(64);
 f.env.BACKUP_UPLOADS_VOLUME='fixture_uploads';f.env.BACKUP_COMPOSE_PROJECT='fixture';f.env.BACKUP_DOCKER_NETWORK='fixture_default';
 f.fake('docker',`const fs=require('node:fs');const args=process.argv.slice(2);
 fs.appendFileSync(${JSON.stringify(join(f.dir,'calls.jsonl'))},JSON.stringify({tool:'docker',args})+'\\n');
 if(args[0]==='volume')console.log(JSON.stringify([{Labels:{'com.docker.compose.project':'fixture','com.docker.compose.volume':'tappix_uploads'}}]));
 else if(args[0]==='run')process.stdout.write('synthetic-bundle');`);
 const result=f.run();assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/\.tar\n$/);
 const args=f.calls().find(c=>c.tool==='docker'&&c.args[0]==='run').args;
 assert(args.includes('type=volume,source=fixture_uploads,target=/uploads,readonly'));
 assert(args.includes('DATABASE_URL'));assert(!args.some(a=>a.includes('db-secret')));
 assert(f.calls().some(c=>c.tool==='restic'&&c.args.includes('backup')));
});

test('database URI becomes libpq environment fields with decoded credentials and preserved TLS', () => {
  assert.deepEqual(databaseEnvironment('postgresql://user:p%40ss%3Aword@[2001:4860::1]:5433/my%20db?sslmode=verify-full&connect_timeout=10'), {
    PGHOST: '2001:4860::1', PGPORT: '5433', PGDATABASE: 'my db', PGUSER: 'user', PGPASSWORD: 'p@ss:word',
    PGSSLMODE: 'verify-full', PGCONNECT_TIMEOUT: '10',
  });
  for (const uri of ['not-a-url', 'https://user:pass@db/test', 'postgresql://db/',
    'postgresql://db/test?sslmode=require&sslmode=disable', 'postgresql://db/test?unknown=1',
    'postgresql://db/test?options=%00']) assert.throws(() => databaseEnvironment(uri));
});

test('only explicit remote HTTPS restic targets are accepted', async () => {
  for (const repository of ['/tmp/repo', './repo', 'local:/tmp/repo', 'sftp:host:/repo',
    'rclone:remote:repo', 's3:bucket', 's3:http://8.8.8.8/bucket', 'rest:http://8.8.8.8/repo',
    'rest:https://user:secret@8.8.8.8/repo', 's3:https://8.8.8.8/bucket?token=secret',
    's3:https://8.8.8.8/bucket#fragment', 'rest:https://localhost/repo',
    's3:https://8.8.8.8/bucket?', 'rest:https://8.8.8.8/repo#',
    'rest:https://127.0.0.1/repo', 'rest:https://127.1/repo', 'rest:https://[::1]/repo',
    'rest:https://[::ffff:127.0.0.1]/repo', 'rest:https://10.0.0.1/repo',
    'rest:https://169.254.169.254/repo', 'rest:https://[fc00::1]/repo',
    'rest:https://0.0.0.0/repo', 's3:https://8.8.8.8/', 'rest:https://8.8.8.8/repo\\escape']) {
    await assert.rejects(validateRepository(repository, { lookup, localAddresses: [] }), undefined, repository);
  }
  for (const repository of [remote, 'rest:https://backup.example.net:443/repo/']) {
    await validateRepository(repository, { lookup, localAddresses: [] });
  }
});

test('DNS failures, mixed local answers, and this host addresses fail closed', async () => {
  const repository = 'rest:https://backup.example.net/repo';
  await assert.rejects(validateRepository(repository, { lookup: async () => { throw Error('DNS'); } }));
  await assert.rejects(validateRepository(repository, { lookup: async () => [] }));
  await assert.rejects(validateRepository(repository, { lookup: async () => [
    { address: '8.8.8.8' }, { address: '127.0.0.1' },
  ] }));
  await assert.rejects(validateRepository(remote, { lookup, localAddresses: ['8.8.8.8'] }));
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-offsite-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const backup = join(dir, 'tappix-backups');
  mkdirSync(backup, { mode: 0o700 });
  const password = join(dir, 'password');
  writeFileSync(password, 'fixture-encryption-password', { mode: 0o600 });
  const config = join(dir, 'backup.env');
  const settings = {
    BACKUP_OFFSITE_ENABLED: 'true', RESTIC_REPOSITORY: remote,
    RESTIC_PASSWORD_FILE: password, AWS_ACCESS_KEY_ID: 'fixture-access',
    AWS_SECRET_ACCESS_KEY: 'fixture-secret',
  };
  const configure = (overrides = {}) => writeFileSync(config,
    Object.entries({ ...settings, ...overrides }).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  configure();
  const log = join(dir, 'calls.jsonl');
  const env = { PATH: `${bin}:${process.env.PATH}`, APP_ENV: 'production',
    DATABASE_URL: 'postgresql://fixture:db-secret@db.invalid/fixture',
    BACKUP_DIR: backup, BACKUP_OFFSITE_ENV_FILE: config };
  const fake = (name, body) => writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`, { mode: 0o755 });
  fake('docker', `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ tool: 'docker', args,
      pg: process.env.PGDATABASE, password: process.env.PGPASSWORD, dsn: process.env.DATABASE_URL }) + '\\n');
    if (args.some(a => a.includes('db-secret'))) process.exit(41);
    process.stdout.write('PGDMP-disposable-fixture-only');
  `);
  const restic = (failure = '') => fake('restic', `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ tool: 'restic', args, env: process.env }) + '\\n');
    const failure = ${JSON.stringify(failure)};
    if ((failure === 'preflight' && args.includes('cat')) ||
        (failure === 'partial' && args.includes('backup')) ||
        (failure === 'verify' && args.includes('snapshots'))) {
      console.error('fixture-secret db-secret fixture-encryption-password'); process.exit(3);
    }
    if (args.includes('backup')) console.log(JSON.stringify({ message_type: 'summary',
      snapshot_id: failure === 'missing-summary' ? undefined : 'a'.repeat(64) }));
    if (args.includes('snapshots')) console.log(JSON.stringify([{ id: 'a'.repeat(64) }]));
  `);
  restic();
  const run = () => spawnSync('/bin/sh', [script], { env, encoding: 'utf8', timeout: 15000 });
  const calls = () => { try { return readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
  return { dir, bin, backup, password, config, configure, env, fake, restic, run, calls };
}

test('unsafe backup directories fail before any mkdir or chmod, including canonical aliases', t => {
  const f = fixture(t);
  const touched = join(f.dir, 'mutation-attempt');
  for (const command of ['mkdir', 'chmod']) {
    f.fake(command, `require('node:fs').writeFileSync(${JSON.stringify(touched)}, 'attempt'); process.exit(93);`);
  }
  const rootAlias = join(f.dir, 'root-alias');
  symlinkSync('/', rootAlias);
  const shared = join(f.dir, 'shared');
  mkdirSync(shared);
  const sharedAlias = join(f.dir, 'shared-alias', 'tappix-backups');
  mkdirSync(join(f.dir, 'shared-alias'));
  symlinkSync(shared, sharedAlias);
  for (const path of ['relative/backups', '/', '/var', '/var/../', '/var/backups',
    '/tmp', '/etc/tappix-backups', '/usr/local/tappix-backups', shared, rootAlias,
    `${rootAlias}var/..`, sharedAlias, `${f.backup}/..`, join(f.dir, 'missing', 'tappix-backups')]) {
    f.env.BACKUP_DIR = path;
    const result = f.run();
    assert.notEqual(result.status, 0, path);
    assert.match(result.stderr, /Invalid BACKUP_DIR/, path);
    assert.equal(existsSync(touched), false, path);
  }
  assert.deepEqual(f.calls(), []);
});

test('retention removes only expired immediate files and preserves nested or symlinked dumps', t => {
  const f = fixture(t);
  delete f.env.BACKUP_OFFSITE_ENV_FILE;
  const nested = join(f.backup, 'another-app');
  mkdirSync(nested);
  const old = join(f.backup, 'tappix-old.dump');
  const sidecar = `${old}.sha256`;
  const nestedDump = join(nested, 'tappix-unrelated.dump');
  const unrelated = join(f.backup, 'unrelated.dump');
  const outside = join(f.dir, 'tappix-outside.dump');
  for (const path of [old, sidecar, nestedDump, unrelated, outside]) {
    writeFileSync(path, 'disposable fixture', { mode: 0o600 });
    utimesSync(path, new Date(0), new Date(0));
  }
  symlinkSync(outside, join(f.backup, 'tappix-link.dump'));
  symlinkSync(nested, join(f.backup, 'linked-directory'));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(sidecar), false);
  for (const path of [nestedDump, unrelated, outside, join(f.backup, 'tappix-link.dump')]) {
    assert.equal(existsSync(path), true, path);
  }
});

for (const scope of ['database', 'full']) {
  test(`${scope} success prunes only its own expired archive scope`, t => {
    const f = fixture(t);
    delete f.env.BACKUP_OFFSITE_ENV_FILE;
    f.env.BACKUP_SCOPE = scope;
    f.env.TAPPIX_BACKUP_IMAGE = 'sha256:' + 'a'.repeat(64);
    f.env.BACKUP_UPLOADS_VOLUME = 'fixture_uploads';
    f.env.BACKUP_COMPOSE_PROJECT = 'fixture';
    f.env.BACKUP_DOCKER_NETWORK = 'fixture_default';
    f.fake('docker', `const args=process.argv.slice(2);
      if(args[0]==='volume')console.log(JSON.stringify([{Labels:{'com.docker.compose.project':'fixture','com.docker.compose.volume':'tappix_uploads'}}]));
      else process.stdout.write('synthetic-archive');`);
    for (const extension of ['dump', 'tar']) {
      for (const suffix of ['', '.sha256']) {
        const path = join(f.backup, `tappix-old.${extension}${suffix}`);
        writeFileSync(path, 'synthetic-archive');
        utimesSync(path, new Date(0), new Date(0));
      }
    }
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    for (const extension of ['dump', 'tar']) {
      for (const suffix of ['', '.sha256']) {
        assert.equal(existsSync(join(f.backup, `tappix-old.${extension}${suffix}`)),
          extension !== (scope === 'full' ? 'tar' : 'dump'), `${extension}${suffix}`);
      }
    }
    assert.ok(existsSync(result.stdout.trim()));
    assert.ok(existsSync(`${result.stdout.trim()}.sha256`));
  });
}

test('failed full upload preserves the last full archive and its checksum', t => {
  const f = fixture(t);
  f.env.BACKUP_SCOPE = 'full';
  f.env.TAPPIX_BACKUP_IMAGE = 'sha256:' + 'a'.repeat(64);
  f.env.BACKUP_UPLOADS_VOLUME = 'fixture_uploads';
  f.env.BACKUP_COMPOSE_PROJECT = 'fixture';
  f.env.BACKUP_DOCKER_NETWORK = 'fixture_default';
  f.fake('docker', `const args=process.argv.slice(2);
    if(args[0]==='volume')console.log(JSON.stringify([{Labels:{'com.docker.compose.project':'fixture','com.docker.compose.volume':'tappix_uploads'}}]));
    else process.stdout.write('synthetic-bundle');`);
  f.restic('partial');
  for (const suffix of ['', '.sha256']) {
    const path = join(f.backup, `tappix-last-full.tar${suffix}`);
    writeFileSync(path, 'last usable fixture');
    utimesSync(path, new Date(0), new Date(0));
  }
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  for (const suffix of ['', '.sha256']) {
    assert.equal(readFileSync(join(f.backup, `tappix-last-full.tar${suffix}`), 'utf8'), 'last usable fixture');
  }
});

test('a dedicated missing leaf is created under an existing parent', t => {
  const f = fixture(t);
  delete f.env.BACKUP_OFFSITE_ENV_FILE;
  const parent = join(f.dir, 'backups');
  mkdirSync(parent);
  f.env.BACKUP_DIR = join(parent, 'tappix');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(statSync(f.env.BACKUP_DIR).mode & 0o777, 0o700);
  assert.equal(readdirSync(f.env.BACKUP_DIR).length, 2);
});

test('config is private, data-only, allowlisted, and rejects symlinks', async t => {
  const f = fixture(t);
  assert.equal(readConfig(f.config).BACKUP_OFFSITE_ENABLED, 'true');
  chmodSync(f.config, 0o644);
  assert.throws(() => readConfig(f.config));
  chmodSync(f.config, 0o600);
  const link = join(f.dir, 'link');
  symlinkSync(f.config, link);
  assert.throws(() => readConfig(link));
  for (const content of ['RESTIC_PASSWORD_COMMAND=echo secret', 'export BACKUP_OFFSITE_ENABLED=true',
    'BACKUP_OFFSITE_ENABLED=true\nBACKUP_OFFSITE_ENABLED=false', 'BACKUP_OFFSITE_ENABLED=$(touch nope)']) {
    writeFileSync(f.config, content);
    assert.throws(() => readConfig(f.config));
  }
});

test('successful backup uses restic only, keeps credentials out of argv/output, and cleans staging', t => {
  const f = fixture(t);
  f.env.RESTIC_PASSWORD_COMMAND = 'untrusted';
  f.env.HTTPS_PROXY = 'http://127.0.0.1:1234';
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const calls = f.calls();
  const docker = calls.find(c => c.tool === 'docker');
  assert.equal(docker.pg, 'fixture');
  assert.equal(docker.password, 'db-secret');
  assert.equal(docker.dsn, undefined);
  const uploads = calls.filter(c => c.tool === 'restic' && c.args.includes('backup'));
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].env.RESTIC_REPOSITORY, remote);
  assert.equal(uploads[0].env.DATABASE_URL, undefined);
  assert.equal(uploads[0].env.RESTIC_PASSWORD_COMMAND, undefined);
  assert.equal(uploads[0].env.HTTPS_PROXY, undefined);
  assert.equal(existsSync(uploads[0].env.HOME), false);
  assert.equal(uploads[0].args.filter(a => a.endsWith('.dump') || a.endsWith('.sha256')).length, 2);
  assert.ok(calls.some(c => c.tool === 'restic' && c.args.includes('snapshots')));
  for (const call of calls) assert.doesNotMatch(JSON.stringify(call.args), /db-secret|fixture-secret|fixture-encryption-password/);
  for (const call of calls) assert.ok(!call.args.some(arg => ['init', 'forget', 'prune', 'unlock'].includes(arg)));
  assert.doesNotMatch(result.stdout + result.stderr, /db-secret|fixture-secret|fixture-encryption-password/);
  assert.equal(readdirSync(f.backup).length, 2);
  for (const name of readdirSync(f.backup)) assert.equal(statSync(join(f.backup, name)).mode & 0o777, 0o600);
  assert.match(result.stdout, /\.dump\n$/);
});

for (const failure of ['preflight', 'partial', 'verify', 'missing-summary']) {
  test(`${failure} fails without success output or retention`, t => {
    const f = fixture(t);
    f.restic(failure);
    const old = join(f.backup, 'tappix-old.dump');
    writeFileSync(old, 'old disposable fixture', { mode: 0o600 });
    utimesSync(old, new Date(0), new Date(0));
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /fixture-secret|db-secret|fixture-encryption-password/);
    assert.ok(!readdirSync(f.backup).some(n => n.startsWith('.')));
    assert.equal(existsSync(old), true);
    if (failure === 'preflight') assert.ok(!f.calls().some(c => c.tool === 'docker'));
    else assert.equal(readdirSync(f.backup).length, 3);
  });
}

test('failed dump cleans partial plaintext and never uploads', t => {
  const f = fixture(t);
  f.fake('docker', "process.stdout.write('partial fixture'); console.error('db-secret'); process.exit(1)");
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /db-secret/);
  assert.deepEqual(readdirSync(f.backup), []);
  assert.ok(!f.calls().some(c => c.args.includes('backup')));
});

test('monitored script records offsite success, then preserves it on upload failure', t => {
  const f = fixture(t);
  const metrics = join(f.dir, 'metrics');
  mkdirSync(metrics, { mode: 0o755 });
  f.env.BACKUP_METRICS_DIR = metrics;
  assert.equal(f.run().status, 0);
  const state = () => JSON.parse(readFileSync(join(metrics, 'backup-status.json'), 'utf8'));
  const success = state();
  assert.equal(success.last_run_success, 1);
  assert(success.last_offsite_success > 0);
  f.restic('partial');
  assert.notEqual(f.run().status, 0);
  assert.equal(state().last_run_success, 0);
  assert.equal(state().last_offsite_success, success.last_offsite_success);
  assert.equal(state().last_success, success.last_success);
  assert(state().last_finished >= state().last_started);
});

test('monitored local-only script never claims offsite success', t => {
  const f = fixture(t);
  const metrics = join(f.dir, 'metrics');
  mkdirSync(metrics, { mode: 0o755 });
  f.env.BACKUP_METRICS_DIR = metrics;
  delete f.env.BACKUP_OFFSITE_ENV_FILE;
  assert.equal(f.run().status, 0);
  const state = JSON.parse(readFileSync(join(metrics, 'backup-status.json'), 'utf8'));
  assert.equal(state.last_offsite_success, 0);
  assert(state.last_success > 0);
});

test('unwritable or invalid monitoring state fails before making a dump', t => {
  const f = fixture(t);
  f.env.BACKUP_METRICS_DIR = join(f.dir, 'missing-metrics');
  assert.notEqual(f.run().status, 0);
  assert.deepEqual(f.calls(), []);
  assert.deepEqual(readdirSync(f.backup), []);
});

test('monitored offsite configuration failure records failure, not an unfinished run', t => {
  const f = fixture(t);
  const metrics = join(f.dir, 'metrics');
  mkdirSync(metrics, { mode: 0o755 });
  f.env.BACKUP_METRICS_DIR = metrics;
  f.env.BACKUP_OFFSITE_ENV_FILE = join(f.dir, 'missing-config');
  assert.notEqual(f.run().status, 0);
  const state = JSON.parse(readFileSync(join(metrics, 'backup-status.json'), 'utf8'));
  assert.equal(state.last_run_success, 0);
  assert(state.last_finished >= state.last_started);
  assert.equal(state.last_offsite_success, 0);
});

test('offsite is optional, while a configured missing file fails closed', t => {
  const f = fixture(t);
  delete f.env.BACKUP_OFFSITE_ENV_FILE;
  assert.equal(f.run().status, 0);
  assert.ok(!f.calls().some(c => c.tool === 'restic'));
  f.env.BACKUP_OFFSITE_ENV_FILE = join(f.dir, 'missing.env');
  assert.notEqual(f.run().status, 0);
});

test('explicitly disabled offsite needs no backend credentials and makes no restic calls', t => {
  const f = fixture(t);
  writeFileSync(f.config, 'BACKUP_OFFSITE_ENABLED=false\n');
  assert.equal(f.run().status, 0);
  assert.ok(!f.calls().some(c => c.tool === 'restic'));
  const direct = spawnSync(process.execPath, [helper, 'upload', f.config, '/unused'], { env: f.env });
  assert.notEqual(direct.status, 0);
});

for (const failure of ['password-permissions', 'password-symlink', 'password-missing', 'credentials-missing',
  'local-repository', 'config-permissions', 'restic-missing']) {
  test(`${failure} prevents any database dump`, t => {
    const f = fixture(t);
    if (failure === 'password-permissions') chmodSync(f.password, 0o644);
    if (failure === 'password-symlink') {
      symlinkSync(f.password, join(f.dir, 'password-link'));
      f.configure({ RESTIC_PASSWORD_FILE: join(f.dir, 'password-link') });
    }
    if (failure === 'password-missing') rmSync(f.password);
    if (failure === 'credentials-missing') f.configure({ AWS_SECRET_ACCESS_KEY: '' });
    if (failure === 'local-repository') f.configure({ RESTIC_REPOSITORY: '/tmp/not-remote' });
    if (failure === 'config-permissions') chmodSync(f.config, 0o644);
    if (failure === 'restic-missing') {
      rmSync(join(f.bin, 'restic'));
      for (const name of ['date', 'mkdir', 'chmod', 'dirname', 'rmdir']) {
        const path = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
        symlinkSync(path, join(f.bin, name));
      }
      symlinkSync(process.execPath, join(f.bin, 'node'));
      f.env.PATH = f.bin;
    }
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    if (failure === 'restic-missing') assert.match(result.stderr, /Offsite backup failed/);
    assert.ok(!f.calls().some(c => c.tool === 'docker'));
    assert.deepEqual(readdirSync(f.backup), []);
  });
}

test('a checksum failure removes partial checksum and cannot upload or report success', t => {
  const f = fixture(t);
  f.fake('sha256sum', "process.stdout.write('partial'); process.exit(1)");
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.ok(readdirSync(f.backup).every(name => name.endsWith('.dump')));
  assert.ok(!f.calls().some(c => c.args.includes('backup')));
});

test('a mismatched checksum is rejected before upload', t => {
  const f = fixture(t);
  f.fake('sha256sum', "console.log('0'.repeat(64) + '  ' + process.argv[2])");
  assert.notEqual(f.run().status, 0);
  assert.ok(!f.calls().some(c => c.args.includes('backup')));
});

test('empty dumps cannot succeed and staging is cleaned', t => {
  const f = fixture(t);
  f.fake('docker', 'process.exit(0)');
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.deepEqual(readdirSync(f.backup), []);
});

test('concurrent invocation fails without removing another invocation lock', t => {
  const f = fixture(t);
  mkdirSync(join(f.backup, '.backup-production.lock'));
  assert.notEqual(f.run().status, 0);
  assert.equal(existsSync(join(f.backup, '.backup-production.lock')), true);
  assert.deepEqual(f.calls(), []);
});

test('disabling offsite during a dump cannot silently turn a required upload into success', t => {
  const f = fixture(t);
  f.fake('docker', `require('node:fs').writeFileSync(${JSON.stringify(f.config)}, 'BACKUP_OFFSITE_ENABLED=false\\n');
    process.stdout.write('PGDMP-disposable-fixture-only');`);
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(readdirSync(f.backup).length, 2);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} stops restic, cleans its private temporary home, and reports failure`, async t => {
    const f = fixture(t);
    const marker = join(f.dir, 'ready');
    f.fake('restic', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.env.HOME);
      setInterval(() => {}, 1000);`);
    const child = spawn(process.execPath, [helper, 'check', f.config], { env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    const deadline = Date.now() + 5000;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(existsSync(marker), true);
    child.kill(signal);
    const [code] = await closed;
    assert.notEqual(code, 0);
    assert.equal(output, '');
    assert.equal(existsSync(readFileSync(marker, 'utf8')), false);
  });
}

test('real restic disposable LOCAL repository: encrypted fixture and restore round trip (not offhost proof)',
  { skip: !process.env.TAPPIX_OFFSITE_TEST_RESTIC }, t => {
    const f = fixture(t);
    const binary = process.env.TAPPIX_OFFSITE_TEST_RESTIC;
    assert.ok(binary.startsWith('/'));
    const repository = join(f.dir, 'fixture-repository');
    const env = { PATH: process.env.PATH, HOME: f.dir, RESTIC_REPOSITORY: repository,
      RESTIC_PASSWORD_FILE: f.password };
    const run = args => spawnSync(binary, ['--no-cache', ...args], { env, encoding: 'utf8', timeout: 30000 });
    // Initialization is exclusively test setup against an owned disposable local directory.
    assert.equal(run(['init']).status, 0);
    f.fake('restic', `const { spawnSync } = require('node:child_process');
      const result = spawnSync(${JSON.stringify(binary)}, process.argv.slice(2), {
        env: { ...process.env, RESTIC_REPOSITORY: ${JSON.stringify(repository)} }, stdio: 'inherit' });
      process.exit(result.status ?? 1);`);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    const archive = result.stdout.trim();
    assert.equal(run(['check', '--read-data']).status, 0);
    const restored = run(['dump', 'latest', archive]);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(restored.stdout, readFileSync(archive, 'utf8'));
    const wrongKey = spawnSync(binary, ['--no-cache', 'snapshots'], {
      env: { PATH: process.env.PATH, HOME: f.dir, RESTIC_REPOSITORY: repository,
        RESTIC_PASSWORD: 'wrong-disposable-key' }, encoding: 'utf8', timeout: 30000,
    });
    assert.notEqual(wrongKey.status, 0);
    for (const entry of readdirSync(repository, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) assert.equal(readFileSync(join(entry.parentPath, entry.name))
        .includes(Buffer.from('PGDMP-disposable-fixture-only')), false);
    }
  });
