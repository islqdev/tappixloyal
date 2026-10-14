import { lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync, chmodSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const fields = ['last_started', 'last_finished', 'last_success', 'last_offsite_success', 'last_run_success'];
const fail = () => { throw new Error('Backup status is unavailable or invalid; inspect the protected status directory.'); };

function atomicWrite(path, data) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    // Metrics contain fixed numeric state only and must be readable by the exporter.
    writeFileSync(temporary, data, { flag: 'wx', mode: 0o644 });
    chmodSync(temporary, 0o644);
    renameSync(temporary, path);
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export function recordBackupStatus(directory, event, offsite = 'disabled', now = Math.floor(Date.now() / 1000)) {
  if (!isAbsolute(directory) || !['start', 'success', 'failure'].includes(event) ||
      !['enabled', 'disabled'].includes(offsite) || !Number.isSafeInteger(now) || now <= 0) fail();
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o022)) fail();
  const path = join(directory, 'backup-status.json');
  let state = Object.fromEntries(fields.map(key => [key, 0]));
  try {
    const previous = lstatSync(path);
    if (!previous.isFile() || previous.isSymbolicLink() || previous.nlink !== 1 ||
        previous.uid !== process.getuid() || (previous.mode & 0o022) || previous.size > 4096) fail();
    state = JSON.parse(readFileSync(path, 'utf8'));
    if (!state || Object.keys(state).length !== fields.length ||
        fields.some(key => !Number.isSafeInteger(state[key]) || state[key] < 0) || state.last_run_success > 1) fail();
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (event === 'start') {
    state.last_started = now;
    state.last_finished = 0;
    state.last_run_success = 0;
  } else {
    if (!state.last_started || now < state.last_started) fail();
    state.last_finished = now;
    state.last_run_success = Number(event === 'success');
    if (event === 'success') {
      state.last_success = now;
      if (offsite === 'enabled') state.last_offsite_success = now;
    }
  }
  const metrics = fields.map(key => {
    const name = `tappix_backup_${key}${key === 'last_run_success' ? '' : '_timestamp_seconds'}`;
    return `# TYPE ${name} gauge\n${name} ${state[key]}\n`;
  }).join('');
  atomicWrite(path, JSON.stringify(state) + '\n');
  atomicWrite(join(directory, 'tappix-backup.prom'), metrics);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length < 4 || process.argv.length > 5) fail();
    recordBackupStatus(process.argv[2], process.argv[3], process.argv[4]);
  } catch {
    console.error('Backup status update failed; check the protected status directory.');
    process.exitCode = 1;
  }
}
