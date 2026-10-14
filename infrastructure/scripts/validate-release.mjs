import { validProductionDSN } from './validate-production-dsn.mjs';

const env = process.env;
function requireValue(ok, message) {
  if (!ok) { console.error(message); process.exit(2); }
}

function databaseIdentity(value) {
  requireValue(validProductionDSN(value), 'Database URL must use exactly one sslmode=verify-full');
  try {
    const url = new URL(value);
    // Query overrides make the visible URI role/target unreliable for this gate.
    const overrides = ['user', 'password', 'host', 'hostaddr', 'port', 'dbname', 'database', 'service', 'servicefile'];
    requireValue(![...url.searchParams.keys()].some(key => overrides.includes(key.toLowerCase())),
      'Database identity overrides are forbidden in release URLs');
    const user = decodeURIComponent(url.username);
    const database = decodeURIComponent(url.pathname.slice(1));
    requireValue(Boolean(user) && !/[\x00-\x1f\x7f]/.test(user + database),
      'Database URL must specify an explicit valid role and database');
    return { user, database, host: url.hostname.toLowerCase(), port: url.port || '5432' };
  } catch {
    requireValue(false, 'Invalid database identity in release URL');
  }
}

requireValue(env.APP_ENV === 'production', 'APP_ENV=production is required');
requireValue(env.OTP_DEV_MODE === 'false', 'OTP_DEV_MODE=false is required');
requireValue(!env.TAPPIX_SEED_DEMO || env.TAPPIX_SEED_DEMO === '0', 'Demo seed mode is forbidden in production');
requireValue(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(env.RELEASE_SHA || ''), 'RELEASE_SHA must be a full commit ID');

// Require a named repository and a SHA-256 digest, never a mutable tag alone.
const component = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const image = new RegExp(`^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*(?::[0-9]+)?/)?${component}(?:/${component})*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?@sha256:[a-f0-9]{64}$`);
for (const key of ['TAPPIX_WEB_IMAGE', 'TAPPIX_API_IMAGE']) {
  const value = env[key] || '';
  requireValue(!/\s/.test(value) && image.test(value), `${key} must be a repository@sha256:<64 lowercase hex characters> reference`);
}
requireValue(validProductionDSN(env.DATABASE_URL), 'Runtime DATABASE_URL must use exactly one sslmode=verify-full');
const runtime = databaseIdentity(env.DATABASE_URL);
for (const key of ['REDIS_PASSWORD', 'JWT_SECRET', 'INTEGRATION_ENCRYPTION_KEY', 'METRICS_TOKEN', 'ACME_EMAIL']) {
  requireValue(Boolean(env[key]), `${key} is required`);
}
for (const key of ['DATABASE_URL', 'MIGRATION_DATABASE_URL', 'REDIS_PASSWORD', 'JWT_SECRET',
  'INTEGRATION_ENCRYPTION_KEY', 'METRICS_TOKEN', 'TAPPIX_WEB_IMAGE', 'TAPPIX_API_IMAGE']) {
  requireValue(!/REQUIRED|Admin2026!|Tappix2026!|DocMed2026!/.test(env[key] || ''), 'Placeholder or demo credential refused');
}
const domain = env.APP_DOMAIN || '';
requireValue(domain.length <= 253 && !/\s/.test(domain) &&
  /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(domain),
'APP_DOMAIN must be a DNS hostname without a scheme, path, or credentials');
let apiURL;
try { apiURL = new URL(env.API_URL); } catch { /* Report only a fixed diagnostic below. */ }
requireValue(apiURL?.protocol === 'https:' && !apiURL.username && !apiURL.password && !apiURL.hash,
  'API_URL must be an HTTPS URL without credentials or a fragment');
if (process.argv[2] === 'deploy') {
  requireValue(Boolean(env.MIGRATION_DATABASE_URL), 'Provide MIGRATION_DATABASE_URL for this deployment only');
  requireValue(env.MIGRATION_DATABASE_URL !== env.DATABASE_URL, 'Runtime and migration credentials must be separate');
  requireValue(validProductionDSN(env.MIGRATION_DATABASE_URL), 'Migration DATABASE_URL must use exactly one sslmode=verify-full');
  const migration = databaseIdentity(env.MIGRATION_DATABASE_URL);
  requireValue(migration.user !== runtime.user, 'Runtime and migration database roles must be distinct');
  requireValue(['host', 'port', 'database'].every(key => migration[key] === runtime[key]),
    'Runtime and migration URLs must address the same database endpoint');
}
