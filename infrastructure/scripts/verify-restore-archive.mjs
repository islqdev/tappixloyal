import { verifyArchive } from './verify-production-backup.mjs';

try {
  await verifyArchive(process.argv[2]);
} catch {
  console.error('Backup checksum verification failed; database was not touched.');
  process.exitCode = 1;
}
