import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, chmodSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordBackupStatus } from './backup-status.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-backup-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const read = dir => JSON.parse(readFileSync(join(dir, 'backup-status.json'), 'utf8'));

test('success is recorded only on completion and offsite success is separate', t => {
  const dir = fixture(t);
  recordBackupStatus(dir, 'start', 'disabled', 100);
  assert.equal(read(dir).last_success, 0);
  recordBackupStatus(dir, 'success', 'disabled', 110);
  assert.equal(read(dir).last_success, 110);
  assert.equal(read(dir).last_offsite_success, 0);
  recordBackupStatus(dir, 'start', 'disabled', 120);
  recordBackupStatus(dir, 'success', 'enabled', 130);
  assert.equal(read(dir).last_offsite_success, 130);
  assert.equal(read(dir).last_finished, 130);
  assert.equal(read(dir).last_run_success, 1);
});
test('failure and interrupted runs preserve the last confirmed success', t => {
  const dir = fixture(t);
  recordBackupStatus(dir, 'start', 'disabled', 100);
  recordBackupStatus(dir, 'success', 'enabled', 110);
  recordBackupStatus(dir, 'start', 'disabled', 120);
  assert.equal(read(dir).last_finished, 0);
  assert.equal(read(dir).last_started, 120);
  recordBackupStatus(dir, 'failure', 'enabled', 130);
  assert.equal(read(dir).last_success, 110);
  assert.equal(read(dir).last_offsite_success, 110);
  assert.equal(read(dir).last_run_success, 0);
  assert.equal(read(dir).last_finished, 130);
});
test('textfile contains only fixed gauges, not local paths or credentials', t => {
  const dir = fixture(t);
  const mask = process.umask(0o077);
  try { recordBackupStatus(dir, 'start', 'disabled', 100); } finally { process.umask(mask); }
  assert.equal(statSync(join(dir, 'tappix-backup.prom')).mode & 0o777, 0o644);
  const output = readFileSync(join(dir, 'tappix-backup.prom'), 'utf8');
  assert.match(output, /^tappix_backup_last_started_timestamp_seconds 100$/m);
  assert.match(output, /^tappix_backup_last_offsite_success_timestamp_seconds 0$/m);
  assert(!output.includes(dir));
  assert(!output.includes('{'));
});
test('bad state, unsafe directory and symlink state fail without replacement', t => {
  const dir = fixture(t);
  assert.throws(() => recordBackupStatus('relative', 'start'));
  assert.throws(() => recordBackupStatus(dir, 'unknown'));
  assert.throws(() => recordBackupStatus(dir, 'success', 'unknown'));
  const state = join(dir, 'backup-status.json');
  writeFileSync(state, '{bad state');
  assert.throws(() => recordBackupStatus(dir, 'start'));
  assert.equal(readFileSync(state, 'utf8'), '{bad state');
  rmSync(state);
  const target = join(dir, 'target');
  writeFileSync(target, 'unchanged');
  symlinkSync(target, state);
  assert.throws(() => recordBackupStatus(dir, 'start'));
  assert.equal(readFileSync(target, 'utf8'), 'unchanged');
  rmSync(state);
  chmodSync(dir, 0o777);
  assert.throws(() => recordBackupStatus(dir, 'start'));
});
