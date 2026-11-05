import { constants, openSync, closeSync, fstatSync, readFileSync, statSync, mkdtempSync, rmSync, createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { isIP, BlockList } from 'node:net';
import { dirname, isAbsolute, join, parse } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const keys = new Set(['BACKUP_OFFSITE_ENABLED', 'RESTIC_REPOSITORY', 'RESTIC_PASSWORD_FILE',
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_DEFAULT_REGION',
  'RESTIC_REST_USERNAME', 'RESTIC_REST_PASSWORD']);
const fail = message => { throw new Error(message); };
const excludedIPv6 = new BlockList();
excludedIPv6.addSubnet('2001::', 23, 'ipv6');
excludedIPv6.addSubnet('2001:db8::', 32, 'ipv6');
excludedIPv6.addSubnet('2002::', 16, 'ipv6');

export function databaseEnvironment(value) {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
      url.pathname.length < 2 || url.hash) fail('A PostgreSQL connection URI is required.');
  const env = {
    PGHOST: decodeURIComponent(url.hostname.replace(/^\[|\]$/g, '')),
    PGPORT: url.port || '5432', PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
  };
  const parameters = {
    sslmode: 'PGSSLMODE', sslrootcert: 'PGSSLROOTCERT', sslcert: 'PGSSLCERT', sslkey: 'PGSSLKEY',
    sslpassword: 'PGSSLPASSWORD', sslcrl: 'PGSSLCRL', sslcrldir: 'PGSSLCRLDIR', sslsni: 'PGSSLSNI',
    ssl_min_protocol_version: 'PGSSLMINPROTOCOLVERSION', ssl_max_protocol_version: 'PGSSLMAXPROTOCOLVERSION',
    connect_timeout: 'PGCONNECT_TIMEOUT', application_name: 'PGAPPNAME', options: 'PGOPTIONS',
    channel_binding: 'PGCHANNELBINDING', target_session_attrs: 'PGTARGETSESSIONATTRS',
    gssencmode: 'PGGSSENCMODE', require_auth: 'PGREQUIREAUTH',
  };
  const seen = new Set();
  for (const [key, val] of url.searchParams) {
    if (!Object.hasOwn(parameters, key) || seen.has(key)) fail('Unsupported or duplicate database URI parameter.');
    env[parameters[key]] = val;
    seen.add(key);
  }
  if (Object.values(env).some(val => /[\x00-\x1f\x7f]/.test(val))) fail('Invalid database connection parameter.');
  return env;
}

function dumpDatabase() {
  const pg = databaseEnvironment(process.env.DATABASE_URL);
  const env = { ...process.env, ...pg };
  delete env.DATABASE_URL;
  const result = spawnSync('docker', ['run', '--rm', ...Object.keys(pg).flatMap(key => ['-e', key]),
    'postgres:17-alpine', 'pg_dump', '--no-password', '--format=custom', '--no-owner', '--no-privileges'],
  { env, stdio: ['ignore', 'inherit', 'ignore'], timeout: 2 * 60 * 60 * 1000, killSignal: 'SIGKILL' });
  if (result.error || result.status !== 0) fail('PostgreSQL dump failed.');
}

function dumpBundle(work) {
  const image = process.env.TAPPIX_BACKUP_IMAGE || '';
  const volume = process.env.BACKUP_UPLOADS_VOLUME || '';
  const project = process.env.BACKUP_COMPOSE_PROJECT || '';
  const network = process.env.BACKUP_DOCKER_NETWORK || '';
  const uploadsGroup = process.env.BACKUP_UPLOADS_GID || '10001';
  if (!/^(?:[A-Za-z0-9][A-Za-z0-9./:_-]*@)?sha256:[a-f0-9]{64}$/.test(image) ||
      [volume, project, network].some(v => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(v)) ||
      !/^\d{1,10}$/.test(uploadsGroup) || !isAbsolute(work || '') || /[,\r\n]/.test(work)) fail('Full backup configuration is required.');
  const info = statSync(work);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) fail('Unsafe staging directory.');
  const inspection = spawnSync('docker', ['volume', 'inspect', volume], { encoding: 'utf8', timeout: 30000 });
  if (inspection.status !== 0) fail('Upload volume does not exist.');
  const volumes = JSON.parse(inspection.stdout);
  if (volumes.length !== 1 || volumes[0].Labels?.['com.docker.compose.project'] !== project ||
      volumes[0].Labels?.['com.docker.compose.volume'] !== 'tappix_uploads') fail('Upload volume ownership mismatch.');
  const pg = databaseEnvironment(process.env.DATABASE_URL);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  Object.assign(env, pg, { UPLOAD_DIR: '/uploads', BACKUP_WORK_DIR: '/work' });
  const name = `tappix-backup-${randomUUID()}`;
  try {
    const result = spawnSync('docker', ['run', '--rm', '--name', name, '--network', network,
      '--user', `${process.getuid()}:${process.getgid()}`,
      '--read-only', '--cap-drop=ALL', '--group-add', uploadsGroup, '--security-opt=no-new-privileges', '--memory=512m', '--cpus=1',
      '--mount', `type=volume,source=${volume},target=/uploads,readonly`,
      '--mount', `type=bind,source=${work},target=/work`,
      ...[...Object.keys(pg), 'DATABASE_URL', 'UPLOAD_DIR', 'BACKUP_WORK_DIR', 'BACKUP_MAX_BYTES'].flatMap(key => ['-e', key]),
      image, 'snapshot'], { env, stdio: ['ignore', 'inherit', 'ignore'], timeout: 125 * 60 * 1000, killSignal: 'SIGKILL' });
    if (result.error || result.status !== 0) fail('Coordinated backup failed.');
  } finally {
    // A killed Docker client does not necessarily stop its container.
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 30000 });
  }
}

function privateFile(path, read = false) {
  if (!isAbsolute(path)) fail('Offsite files must use absolute paths.');
  // Parent permissions protect the pathname from replacement by another account.
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const info = statSync(parent);
    if (![0, process.getuid()].includes(info.uid) || ((info.mode & 0o022) && !(info.mode & 0o1000))) {
      fail('Offsite file parent directory is not protected.');
    }
    if (parent === parse(parent).root) break;
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077) ||
        !(info.mode & 0o400) || info.size === 0 || info.size > 65536) {
      fail('Offsite credential file must be a nonempty private regular file owned by the backup user.');
    }
    return read ? readFileSync(fd, 'utf8') : undefined;
  } finally { closeSync(fd); }
}

export function readConfig(path) {
  const config = {};
  for (const line of privateFile(path, true).split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    if (!match || !keys.has(match[1]) || Object.hasOwn(config, match[1]) || /[\x00-\x1f\x7f]/.test(match[2])) {
      fail('Invalid offsite configuration; use unique allowlisted KEY=value lines.');
    }
    config[match[1]] = match[2];
  }
  if (!['true', 'false'].includes(config.BACKUP_OFFSITE_ENABLED)) fail('BACKUP_OFFSITE_ENABLED must be true or false.');
  return config;
}

function publicAddress(address) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  // Only global unicast IPv6, excluding documentation and transition ranges.
  return isIP(address) === 6 && /^[23]/i.test(address) &&
    !excludedIPv6.check(address, 'ipv6');
}

export async function validateRepository(repository, options = {}) {
  if (typeof repository !== 'string' || !/^(s3|rest):https:\/\//.test(repository) ||
      /[\s\\%?#]/.test(repository)) fail('Offsite repository must be an explicit remote HTTPS s3: or rest: target.');
  const url = new URL(repository.slice(repository.indexOf(':') + 1));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !url.pathname.split('/').some(Boolean) || (!host.includes('.') && !isIP(host)) ||
      /(^|\.)(localhost|local|internal)\.?$/i.test(host)) fail('Unsafe offsite repository target.');
  const addresses = isIP(host) ? [{ address: host }] : await (options.lookup || lookup)(host, { all: true });
  const local = options.localAddresses || Object.values(networkInterfaces()).flat().map(item => item.address);
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address) || local.includes(address))) {
    fail('Offsite repository must resolve exclusively to remote public addresses.');
  }
}

function runRestic(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('restic', ['--no-cache', ...args], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    let interrupted = false;
    let forceTimer;
    const stop = () => {
      interrupted = true;
      child.kill('SIGTERM');
      forceTimer ??= setTimeout(() => child.kill('SIGKILL'), 5000);
    };
    const timer = setTimeout(stop, 60 * 60 * 1000);
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.length > 4 * 1024 * 1024) stop();
    });
    child.on('error', () => { interrupted = true; });
    child.on('close', code => {
      clearTimeout(timer);
      clearTimeout(forceTimer);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      if (code !== 0 || interrupted) reject(new Error('Restic operation failed; no offsite success recorded.'));
      else resolve(output);
    });
  });
}

async function verifyArchive(archive) {
  if (!isAbsolute(archive) || !/\/tappix-[A-Za-z0-9-]+\.(dump|tar)$/.test(archive)) fail('Invalid offsite archive path.');
  const handles = [];
  try {
    for (const path of [archive, `${archive}.sha256`]) {
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      handles.push(fd);
      const info = fstatSync(fd);
      if (!info.isFile() || !info.size || info.uid !== process.getuid() || (info.mode & 0o077) || info.nlink !== 1) {
        fail('Offsite archive and checksum must be private regular files.');
      }
    }
    if (fstatSync(handles[1]).size > 16384) fail('Invalid archive checksum.');
    const expected = readFileSync(handles[1], 'utf8');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive, { fd: handles[0], autoClose: false })) hash.update(chunk);
    if (expected !== `${hash.digest('hex')}  ${archive}\n`) fail('Archive checksum mismatch.');
  } finally { for (const fd of handles) closeSync(fd); }
}

export async function offsite(mode, configPath, archive) {
  if (!['check', 'upload'].includes(mode) || (mode === 'upload' && !archive)) fail('Invalid offsite command.');
  const config = readConfig(configPath);
  if (config.BACKUP_OFFSITE_ENABLED === 'false') {
    if (mode === 'upload') fail('Offsite upload is disabled.');
    console.log('disabled');
    return;
  }
  await validateRepository(config.RESTIC_REPOSITORY);
  privateFile(config.RESTIC_PASSWORD_FILE || '');
  const required = config.RESTIC_REPOSITORY.startsWith('s3:')
    ? ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] : ['RESTIC_REST_USERNAME', 'RESTIC_REST_PASSWORD'];
  if (required.some(key => !config[key])) fail('Offsite backend credentials are required in the private config.');
  const home = mkdtempSync(join(tmpdir(), 'tappix-offsite-'));
  try {
    // No inherited proxies, password commands, cloud profiles, or production DSN.
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, AWS_EC2_METADATA_DISABLED: 'true' };
    for (const [key, value] of Object.entries(config)) if (key !== 'BACKUP_OFFSITE_ENABLED') env[key] = value;
    await runRestic(['cat', 'config'], env);
    if (mode === 'check') { console.log('enabled'); return; }
    await verifyArchive(archive);
    const output = await runRestic(['backup', '--json', '--quiet', '--host', 'tappix-production',
      '--tag', 'tappix-production', '--', archive, `${archive}.sha256`], env);
    const summaries = output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      .filter(item => item.message_type === 'summary');
    const id = summaries.length === 1 && summaries[0].snapshot_id;
    if (!/^[a-f0-9]{64}$/.test(id || '')) fail('Restic did not confirm a complete snapshot.');
    const snapshots = JSON.parse(await runRestic(['snapshots', '--json', id], env));
    if (!Array.isArray(snapshots) || snapshots.length !== 1 || snapshots[0].id !== id) {
      fail('Restic snapshot confirmation failed.');
    }
    console.error('Encrypted offsite snapshot confirmed.');
  } finally { rmSync(home, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Do not print raw exception messages: dependency errors may contain credentials.
  if (process.argv[2] === 'bundle' && process.argv.length === 4) {
    try { dumpBundle(process.argv[3]); } catch { console.error('Coordinated backup failed.'); process.exitCode = 1; }
  } else if (process.argv[2] === 'dump' && process.argv.length === 3) {
    try { dumpDatabase(); } catch { console.error('PostgreSQL dump failed.'); process.exitCode = 1; }
  } else {
    offsite(...process.argv.slice(2)).catch(() => {
      console.error('Offsite backup failed; check private configuration, repository access, and restic installation.');
      process.exitCode = 1;
    });
  }
}
