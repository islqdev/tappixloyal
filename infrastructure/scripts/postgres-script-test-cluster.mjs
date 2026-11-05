import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Opt in with a local PostgreSQL bin directory. Never use inherited PG*/Docker
// settings: each test owns a fresh cluster with only a private Unix socket.
export const postgresTestBin = process.env.TAPPIX_TEST_POSTGRES_BIN;

export function disposablePostgres(t) {
  assert.ok(isAbsolute(postgresTestBin), 'TAPPIX_TEST_POSTGRES_BIN must be absolute');
  const root = mkdtempSync('/tmp/tappix-pg-test-');
  const data = join(root, 'data');
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C', PGHOST: root,
    PGUSER: 'fixture', PGDATABASE: 'postgres', PGCONNECT_TIMEOUT: '5' };
  const exec = (command, args, options = {}) => spawnSync(join(postgresTestBin, command), args,
    { env, encoding: 'utf8', timeout: 30000, ...options });
  let started = false;
  t.after(() => {
    if (started) {
      const stopped = exec('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
      assert.equal(stopped.status, 0, 'could not stop owned test cluster');
    }
    rmSync(root, { recursive: true, force: true });
  });
  assert.equal(exec('initdb', ['-D', data, '--auth=trust', '--username=fixture',
    '--locale=C', '--encoding=UTF8', '--no-sync']).status, 0, 'test initdb failed');
  // Mark before starting so a failed acknowledgement still attempts cleanup.
  started = true;
  assert.equal(exec('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start',
    '-o', `-F -c listen_addresses='' -c unix_socket_directories='${root}' -c unix_socket_permissions=0700`]).status,
  0, 'test cluster start failed');
  return {
    query(sql, extra = {}) {
      const result = exec('psql', ['-X', '--no-password', '-At', '-v', 'ON_ERROR_STOP=1', '--file', '-'],
        { input: sql, env: { ...env, ...extra } });
      assert.equal(result.status, 0, 'synthetic fixture query failed');
      return result.stdout.trim();
    },
    dump() {
      const result = exec('pg_dump', ['--clean', '--if-exists', '--no-owner', '--no-privileges']);
      assert.equal(result.status, 0, 'synthetic fixture dump failed');
      return result.stdout;
    },
    installDockerAdapter(dir) {
      // Only psql is supported. Every connection is pinned to this owned socket.
      writeFileSync(join(dir, 'docker'), `#!${process.execPath}
        const { spawnSync } = require('node:child_process');
        const args = process.argv.slice(2);
        const index = args.indexOf('psql');
        if (index < 0) process.exit(2);
        const env = ${JSON.stringify(env)};
        for (const key of ['BOOTSTRAP_ADMIN_EMAIL', 'BOOTSTRAP_ADMIN_PASSWORD']) {
          if (process.env[key] !== undefined) env[key] = process.env[key];
        }
        const result = spawnSync(${JSON.stringify(join(postgresTestBin, 'psql'))}, args.slice(index + 1),
          { env, stdio: 'inherit', timeout: 15000 });
        process.exit(result.status ?? 1);
      `, { mode: 0o755 });
    },
  };
}
