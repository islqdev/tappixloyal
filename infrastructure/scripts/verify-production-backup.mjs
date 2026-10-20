import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const label = 'tappix.qa.backup-restore';
const criticalTables = ['companies', 'users', 'customers', 'company_settings', 'loyalty_rules',
  'loyalty_programs', 'loyalty_program_versions', 'visits', 'customer_rewards',
  'sales_transactions', 'customer_events', 'audit_logs', 'customer_verified_emails', 'telegram_customer_links',
  'bonus_ledger', 'customer_wheel_spins', 'files'];

function docker(args) {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', timeout: 180_000,
      stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    // Database errors may contain customer rows. Never forward raw command output.
    throw new Error(`Backup verification Docker ${args[0]} failed.`);
  }
}

export async function verifyArchive(path) {
  if (!path || !statSync(path).isFile()) throw new Error('A trusted custom-format backup file is required.');
  const archive = realpathSync(path);
  let recorded;
  try { recorded = readFileSync(`${archive}.sha256`, 'utf8').trim().split(/\s+/)[0]; }
  catch { throw new Error('Backup checksum sidecar is required.'); }
  if (!/^[a-f0-9]{64}$/i.test(recorded)) throw new Error('Invalid backup checksum.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest('hex') !== recorded.toLowerCase()) throw new Error('Backup checksum mismatch.');
  return archive;
}

export function restoreContainerArgs(name, password) {
  return ['create', '--pull=never', '--name', name, '--label', `${label}=${name}`,
    '--network', 'none', '--memory', '2g', '--cpus', '2', '--pids-limit', '128',
    '--security-opt', 'no-new-privileges:true',
    '--tmpfs', '/var/lib/postgresql/data:rw,size=1073741824',
    '--env', 'POSTGRES_USER=restore_check', '--env', 'POSTGRES_DB=restored',
    '--env', `POSTGRES_PASSWORD=${password}`, 'postgres:17-alpine'];
}

function psqlArgs(container, user, database, query) {
  return ['exec', container, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
    '-U', user, '-d', database, '-c', query];
}

async function rowDigest(args) {
  return new Promise((done, reject) => {
    const hash = createHash('sha256');
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const timeout = setTimeout(() => child.kill('SIGKILL'), 180_000);
    child.stdout.on('data', chunk => hash.update(chunk));
    child.once('error', () => { clearTimeout(timeout); reject(new Error('Backup fingerprint failed.')); });
    child.once('close', code => {
      clearTimeout(timeout);
      if (code === 0) done(hash.digest('hex'));
      else reject(new Error('Backup fingerprint failed.'));
    });
  });
}

export async function databaseSnapshot(container, user, database) {
  const query = sql => docker(psqlArgs(container, user, database, sql));
  const result = { migrations: query('SELECT max(version) FROM public.schema_migrations'), tables: {} };
  if (!result.migrations) throw new Error('Restored migration history is empty.');
  for (const table of criticalTables) {
    // Table names are a fixed allowlist; canonical rows are hashed, never logged.
    const count = Number(query(`SELECT count(*) FROM public.${table}`));
    const sha256 = await rowDigest(psqlArgs(container, user, database,
      `COPY (SELECT to_jsonb(t)::text FROM public.${table} t ORDER BY to_jsonb(t)::text COLLATE "C") TO STDOUT`));
    result.tables[table] = { count, sha256 };
  }
  const invalid = Number(query(`SELECT count(*) FROM public.visits v
    JOIN public.customers c ON c.id=v.customer_id WHERE c.company_id<>v.company_id`)) +
    Number(query(`SELECT count(*) FROM public.customer_rewards r
    JOIN public.customers c ON c.id=r.customer_id WHERE c.company_id<>r.company_id`));
  if (invalid) throw new Error('Restored visits or rewards cross company boundaries.');
  return result;
}

export function assertSnapshot(expected, actual) {
  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    throw new Error('Backup contents differ from the frozen source snapshot.');
  }
}

export async function verifyBackup(path, expected, { registerCleanup, files, format = 'custom' } = {}) {
  if (!['custom', 'sql.gz'].includes(format)) throw new Error('Unsupported backup format.');
  const archive = await verifyArchive(path);
  const name = `tappix-restore-${randomUUID()}`;
  let created = false;
  const cleanup = () => {
    if (!created) return;
    if (!docker(['ps', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'])) {
      created = false;
      return;
    }
    if (docker(['inspect', '--format', `{{index .Config.Labels "${label}"}}`, name]) !== name) {
      throw new Error('Restore container ownership mismatch; cleanup refused.');
    }
    docker(['rm', '--force', '--volumes', name]);
    created = false;
  };
  const interrupted = signal => { try { cleanup(); } finally { process.exit(signal === 'SIGTERM' ? 143 : 130); } };
  // A caller registering cleanup owns signal handling for the entire operation.
  // Exiting here would bypass its finally blocks (including extracted uploads).
  registerCleanup?.(cleanup);
  if (!registerCleanup) {
    process.once('SIGINT', interrupted);
    process.once('SIGTERM', interrupted);
  }
  try {
    // A lost CLI response does not imply Docker failed to create the container.
    created = true;
    docker(restoreContainerArgs(name, randomBytes(24).toString('hex')));
    docker(['start', name]);
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { ready = docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'restore_check', '-d', 'restored']).includes('accepting connections'); }
      catch { /* Initial database setup is still running. */ }
      if (ready) break;
      await new Promise(done => setTimeout(done, 500));
    }
    if (!ready) throw new Error('Disposable restore database did not become ready.');
    // Copy only this archive, never mount a host directory or pass live credentials.
    if (format === 'sql.gz') {
      docker(['cp', archive, `${name}:/tmp/archive.sql.gz`]);
      // Decompress fully before psql so gzip failures cannot be hidden by a pipe.
      docker(['exec', name, 'sh', '-c',
        'gzip -dc /tmp/archive.sql.gz > /tmp/archive.sql && exec psql -X -q -v ON_ERROR_STOP=1 --single-transaction -U restore_check -d restored -f /tmp/archive.sql']);
    } else {
      docker(['cp', archive, `${name}:/tmp/archive.dump`]);
      docker(['exec', name, 'pg_restore', '--no-owner', '--no-privileges', '--exit-on-error',
        '--single-transaction', '-U', 'restore_check', '-d', 'restored', '/tmp/archive.dump']);
    }
    const snapshot = await databaseSnapshot(name, 'restore_check', 'restored');
    if (files) {
      const actual = JSON.parse(docker(psqlArgs(name, 'restore_check', 'restored',
        `SELECT COALESCE(json_agg(json_build_object('name','uploads/'||storage_name,'size',size_bytes) ORDER BY storage_name),'[]') FROM files WHERE deleted_at IS NULL`)));
      const wanted = files.map(({ name, size }) => ({ name, size })).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      if (JSON.stringify(actual) !== JSON.stringify(wanted)) throw new Error('Restored database file inventory differs from the bundle.');
    }
    if (expected) assertSnapshot(expected, snapshot);
    return { status: 'passed', sourceCompared: Boolean(expected), snapshot };
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
    cleanup();
    registerCleanup?.(undefined);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.env.RESTORE_TEST_DATABASE_URL) throw new Error('External restore targets are no longer accepted. Unset RESTORE_TEST_DATABASE_URL.');
    const format = process.argv[3] === '--legacy-sql-gzip' ? 'sql.gz' : 'custom';
    console.log(JSON.stringify(await verifyBackup(process.argv[2], undefined, { format }), null, 2));
  } catch (error) {
    console.error(error.code ? 'Backup file could not be read.' : error.message);
    process.exitCode = 1;
  }
}
