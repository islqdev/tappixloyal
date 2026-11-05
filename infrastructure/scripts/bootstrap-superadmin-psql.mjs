import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { databaseEnvironment } from './backup-offsite.mjs';

try {
  const pg = databaseEnvironment(process.env.DATABASE_URL);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  Object.assign(env, pg);
  delete env.DATABASE_URL;
  // Forward names only. psql reads admin values with \getenv and SQL-literal quoting.
  const result = spawnSync('docker', ['run', '--rm', '-i',
    ...[...Object.keys(pg), 'BOOTSTRAP_ADMIN_EMAIL', 'BOOTSTRAP_ADMIN_PASSWORD'].flatMap(key => ['-e', key]),
    'postgres:17-alpine', 'psql', '-X', '--no-password', '--single-transaction',
    '-v', 'ON_ERROR_STOP=1', '--file', '-'], {
    env, input: readFileSync(0), stdio: ['pipe', 'ignore', 'ignore'],
  });
  if (result.error || result.status !== 0) throw new Error('bootstrap failed');
} catch {
  // Connection and SQL errors can echo credentials. Do not forward child output.
  console.error('Superadmin bootstrap failed; no successful bootstrap recorded.');
  process.exitCode = 1;
}
