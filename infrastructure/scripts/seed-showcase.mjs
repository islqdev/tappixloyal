import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const companyID = 'de000001-0000-4000-8000-000000000001';
const ownerEmail = 'owner@teply-dvor.example.invalid';
const sqlFile = fileURLToPath(new URL('../seeds/showcase.sql', import.meta.url));

function privateCredentials(file, target) {
  const credentials = { target, tenant: companyID, email: ownerEmail, password: randomBytes(24).toString('base64url') };
  try {
    writeFileSync(file, JSON.stringify(credentials, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return credentials;
  } catch (error) {
    if (error.code !== 'EEXIST') throw new Error('Cannot create the private demo credentials file.');
  }
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid() || stat.size > 4096) {
      throw new Error('invalid file');
    }
    const saved = JSON.parse(readFileSync(fd, 'utf8'));
    if (saved.target !== target || saved.tenant !== companyID || saved.email !== ownerEmail ||
        !/^[A-Za-z0-9_-]{32}$/.test(saved.password ?? '')) throw new Error('invalid credentials');
    return saved;
  } catch {
    throw new Error('Existing credentials must be a private 0600 regular file owned by this user and matching the exact target.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function run(args, env, { execute = spawnSync, log = console.log } = {}) {
  try {
    if (args.length > 1 || (args.length && !['--preview', '--apply'].includes(args[0]))) {
      throw new Error('Usage: node infrastructure/scripts/seed-showcase.mjs [--preview|--apply]');
    }
    if (args[0] !== '--apply') {
      log('Offline preview only; no database/container access or credentials created.');
      log('Tenant: demo-teply-dvor (' + companyID + '). Fictional Russian-language coffee shop.');
      log('12 guests, 48 visits and receipts, 3 reward definitions, reward and bonus history.');
      log('Business: /login ; guest entry: /join/demo-teply-dvor');
      log('Apply requires APP_ENV=demo, exact parent-approved QA project/container/database/role, and a private credentials file.');
      return 0;
    }
    const project = env.TAPPIX_DEMO_PROJECT;
    const dockerContext = env.TAPPIX_DEMO_DOCKER_CONTEXT;
    const dockerHost = env.TAPPIX_DEMO_DOCKER_HOST;
    const containerName = env.TAPPIX_DEMO_CONTAINER;
    const database = env.TAPPIX_DEMO_DATABASE;
    const user = env.TAPPIX_DEMO_USER;
    const file = env.TAPPIX_DEMO_CREDENTIALS_FILE;
    if (env.APP_ENV !== 'demo' || env.TAPPIX_SEED_SHOWCASE !== '1') {
      throw new Error('Refusing: APP_ENV=demo and TAPPIX_SEED_SHOWCASE=1 are required.');
    }
    if (dockerContext !== 'desktop-linux' || !/^unix:\/\/\/[A-Za-z0-9_./-]+$/.test(dockerHost ?? '') ||
        !/^tappixpr[0-9]{8}$/.test(project ?? '') ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(containerName ?? '') ||
        !/^[a-z][a-z0-9_]{0,62}$/.test(database ?? '') ||
        !/^[a-z][a-z0-9_]{0,62}$/.test(user ?? '') ||
        /prod/i.test([project, containerName, database, user].join('/')) ||
        !file || !isAbsolute(file)) {
      throw new Error('Refusing: explicit local Docker Desktop context/socket, QA project (tappixprYYYYMMDD), container, safe database/role and absolute credentials path are required.');
    }
    const target = dockerContext + '|' + dockerHost + '|' + project + '/' + containerName + '/' + database + '@' + user;
    if (env.TAPPIX_DEMO_APPROVED_TARGET !== target) {
      throw new Error('Refusing: parent must approve the exact target and set TAPPIX_DEMO_APPROVED_TARGET=' + target);
    }
    let appURL = '';
    if (env.TAPPIX_DEMO_APP_URL) {
      const url = new URL(env.TAPPIX_DEMO_APP_URL);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.pathname !== '/' || url.search || url.hash) throw new Error('Use an application origin without credentials or a path.');
      appURL = url.origin;
    }
    // Ignore inherited Docker routing/config/TLS settings; pin both daemon calls to one socket.
    const options = { shell: false, encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024,
      env: { PATH: env.PATH ?? process.env.PATH, HOME: env.HOME ?? process.env.HOME } };
    const contextResult = execute('docker', ['context', 'inspect', '--format', '{{json .}}', dockerContext], options);
    if (contextResult.error || contextResult.status !== 0) throw new Error('Cannot inspect the approved local Docker Desktop context.');
    let context;
    try { context = JSON.parse(contextResult.stdout); } catch { throw new Error('Invalid Docker context inspection response.'); }
    if (context.Name !== dockerContext || context.Endpoints?.docker?.Host !== dockerHost) {
      throw new Error('Refusing: the Docker Desktop context endpoint differs from the approved local socket.');
    }
    const dockerArgs = ['--host', dockerHost];
    const inspected = execute('docker', [...dockerArgs, 'inspect', '--type', 'container', '--format', '{{json .}}', containerName], options);
    if (inspected.error || inspected.status !== 0) throw new Error('Cannot inspect the approved QA PostgreSQL container.');
    let container;
    try { container = JSON.parse(inspected.stdout); } catch { throw new Error('Invalid container inspection response.'); }
    const labels = container.Config?.Labels ?? {};
    const configFiles = labels['com.docker.compose.project.config_files'] ?? '';
    if (!/^[a-f0-9]{64}$/.test(container.Id ?? '') || container.State?.Running !== true ||
        labels['com.docker.compose.project'] !== project ||
        labels['com.docker.compose.service'] !== 'postgres' ||
        /prod/i.test(configFiles) ||
        (container.Config?.Env ?? []).some(value => /^(APP_ENV|ENVIRONMENT|ENV)=(prod|production)$/i.test(value))) {
      throw new Error('Refusing: actual container labels, state or environment do not identify the approved non-production QA PostgreSQL.');
    }
    const sql = readFileSync(sqlFile, 'utf8');
    const credentials = privateCredentials(file, target);
    // Validated identifiers and generated base64url password contain no SQL/psql metacharacters.
    const input = "\\set demo_database '" + database + "'\n\\set demo_user '" + user +
      "'\n\\set owner_password '" + credentials.password + "'\n" + sql;
    const result = execute('docker', [
      ...dockerArgs,
      'exec', '-i', '--user', 'postgres', container.Id,
      'env', '-i', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'PGCLIENTENCODING=UTF8',
      'psql', '-X', '--no-password', '--quiet', '--tuples-only', '--no-align', '--single-transaction',
      '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse',
      '--host', '/var/run/postgresql', '--port', '5432', '--username', user, '--dbname', database, '--file', '-',
    ], { ...options, input });
    if (result.error || result.status !== 0 || !/^SHOWCASE_(CREATED|EXISTS)$/m.test(result.stdout ?? '')) {
      // PostgreSQL error context can contain credentials; never forward raw output.
      log('Demo seed failed or connection was interrupted. No reset is performed. Keep the private credentials file and retry only the approved target.');
      return 1;
    }
    log('Demo tenant ready (created or already present): demo-teply-dvor (' + companyID + ').');
    log('Private demo credentials: ' + file);
    log('Business: ' + appURL + '/login ; owner: ' + ownerEmail);
    log('Guest entry: ' + appURL + '/join/demo-teply-dvor');
    return 0;
  } catch (error) {
    log(error.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = run(process.argv.slice(2), process.env);
}
