import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const sourceFiles = [
  'apps/api/internal/httpapi/api.go',
  'apps/api/internal/httpapi/auth.go',
  'apps/api/internal/httpapi/auth_sessions.go',
  'apps/api/internal/httpapi/security.go',
  'apps/api/internal/httpapi/rate_limit.go',
  'apps/api/internal/httpapi/password_recovery.go',
  'apps/api/internal/httpapi/password_reset_worker.go',
  'apps/api/internal/httpapi/customer_otp_atomic.go',
  'apps/api/internal/httpapi/customer_email.go',
  'apps/api/internal/httpapi/customer_code.go',
  'apps/api/internal/httpapi/telegram_wallet_login.go',
  'apps/api/internal/httpapi/guest_wallet_cards.go',
  'apps/api/internal/httpapi/support_sessions.go',
  'apps/business/proxy.ts',
];

export function prepare(root) {
  const reports = join(root, 'strix_runs');
  if (existsSync(reports) && lstatSync(reports).isSymbolicLink()) throw new Error('Report directory must not be a symlink');
  mkdirSync(reports, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(reports, 'auth-review-'));
  const snapshot = join(work, 'source');
  for (const relative of sourceFiles) {
    const source = join(root, relative);
    if (lstatSync(source).isSymbolicLink() || !realpathSync(source).startsWith(realpathSync(root) + sep)) throw new Error(`Source path rejected: ${relative}`);
    const target = join(snapshot, relative);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    copyFileSync(source, target);
  }
  copyFileSync(join(root, 'infrastructure/security/strix-scope.md'), join(work, 'scope.md'));
  writeFileSync(join(work, 'config.json'), JSON.stringify({ env: {} }), { mode: 0o600 });
  writeFileSync(join(work, 'manifest.json'), JSON.stringify({ files: sourceFiles, scope: 'source-only authorization review', budgetUSD: 1.5, maxTurns: 30 }, null, 2), { mode: 0o600 });
  return { work, snapshot };
}

export function run(root, args) {
  if (args.length !== 1 || !['--prepare-only', '--run'].includes(args[0])) throw new Error('Use --prepare-only or --run');
  let key = '';
  if (args[0] === '--run') {
    const file = join(root, 'infrastructure/secrets/strix_api_key');
    if (!existsSync(file)) throw new Error('Missing infrastructure/secrets/strix_api_key; no scan or API call was made');
    if (lstatSync(file).isSymbolicLink() || (lstatSync(file).mode & 0o077)) throw new Error('Key must be a regular private file (chmod 600)');
    key = readFileSync(file, 'utf8').trim();
    if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(key)) throw new Error('Expected one OpenAI API key, without quotes or variable names');
  }
  const { work, snapshot } = prepare(root);
  console.log(`Prepared ${sourceFiles.length} allowlisted files: ${work}`);
  if (!key) return;
  const log = openSync(join(work, 'scan.log'), 'wx', 0o600);
  try {
    const result = spawnSync('strix', ['--config', join(work, 'config.json'), '-n', '-m', 'quick', '--scope-mode', 'full', '--max-budget', '1.5', '--max-turns', '30', '--instruction-file', join(work, 'scope.md'), '--target', snapshot], {
      cwd: work, stdio: ['ignore', log, log], timeout: 15 * 60 * 1000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
        STRIX_LLM: 'openai/gpt-5.4-mini', LLM_API_KEY: key, OPENAI_API_KEY: key,
        LLM_API_BASE: 'https://api.openai.com/v1', STRIX_TELEMETRY: 'false' },
    });
    if (result.error || result.status !== 0) throw new Error(`Strix did not complete successfully; inspect private log in ${work}`);
    console.log(`Strix exited successfully; review findings and completion status under ${work}/strix_runs before drawing conclusions`);
  } finally { closeSync(log); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { run(resolve(import.meta.dirname, '../..'), process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
