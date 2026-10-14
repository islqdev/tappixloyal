import { pathToFileURL } from 'node:url';

export function validProductionDSN(value) {
  try {
    const url = new URL(value);
    return ['postgres:', 'postgresql:'].includes(url.protocol) &&
      Boolean(url.hostname && url.pathname.length > 1) && !url.hash &&
      url.searchParams.getAll('sslmode').length === 1 &&
      url.searchParams.get('sslmode') === 'verify-full';
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!validProductionDSN(process.env.DATABASE_URL)) {
    console.error('DATABASE_URL must be a PostgreSQL URL with exactly one sslmode=verify-full');
    process.exitCode = 2;
  }
}
