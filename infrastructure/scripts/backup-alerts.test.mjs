import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { recordBackupStatus } from './backup-status.mjs';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
const annotations = {
  TappixBackupFailed: 'Tappix backup job failed',
  TappixBackupStale: 'Tappix has no confirmed backup in the last 36 hours',
  TappixOffsiteBackupStale: 'Tappix has no confirmed offsite backup in the last 36 hours',
  TappixBackupStuck: 'Tappix backup has not finished for over four hours',
  TappixBackupMonitoringMissing: 'Tappix backup status cannot be monitored',
};
const labels = { job: 'tappix-backups', instance: 'backup-metrics:9100' };
const series = name => `${name}{job="${labels.job}",instance="${labels.instance}"}`;
const metric = field => `tappix_backup_${field}_timestamp_seconds`;

test('backup rules fire for failures, stale/offsite/missing/stuck states and clear on recovery', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-backup-rules-'));
  // Promtool runs as nobody; Linux preserves the host directory permissions.
  chmodSync(dir, 0o755);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const defaults = {
    up: '1+0x2300', node_textfile_scrape_error: '0+0x2300',
    [metric('last_started')]: '1+0x2300', [metric('last_finished')]: '2+0x2300',
    [metric('last_success')]: '2+0x2300', [metric('last_offsite_success')]: '2+0x2300',
    tappix_backup_last_run_success: '1+0x2300',
  };
  const expect = (alertname, eval_time, firing, withInstance = true) => ({
    eval_time, alertname, exp_alerts: firing ? [{
      exp_labels: { ...(withInstance ? labels : { job: labels.job }), severity: 'critical' },
      exp_annotations: { summary: annotations[alertname], runbook_url: 'docs/runbooks/offsite-backups.md#backup-alerts' },
    }] : [],
  });
  const fixture = (name, overrides, checks) => ({
    name, interval: '1m', input_series: Object.entries({ ...defaults, ...overrides })
      .filter(([, values]) => values !== null).map(([name, values]) => ({ series: series(name), values })),
    alert_rule_test: checks,
  });
  const tests = [
    fixture('healthy completed backup', {}, Object.keys(annotations).map(name => expect(name, '20m', false))),
    fixture('failure then recovery', { tappix_backup_last_run_success: '0 0 0 1+0x10' }, [
      expect('TappixBackupFailed', '1m', false), expect('TappixBackupFailed', '2m', true), expect('TappixBackupFailed', '4m', false),
    ]),
    fixture('in-progress is not a failed job', { [metric('last_finished')]: '0+0x2300', tappix_backup_last_run_success: '0+0x2300' }, [
      expect('TappixBackupFailed', '10m', false), expect('TappixBackupStuck', '250m', true),
    ]),
    fixture('stale daily job', {}, [expect('TappixBackupStale', '37h', true)]),
    fixture('local-only success cannot satisfy offsite requirement', { [metric('last_offsite_success')]: '0+0x2300' }, [
      expect('TappixOffsiteBackupStale', '14m', false), expect('TappixOffsiteBackupStale', '15m', true),
      expect('TappixBackupStale', '15m', false),
    ]),
    fixture('no prior success', { [metric('last_success')]: '0+0x2300' }, [expect('TappixBackupStale', '15m', true)]),
    fixture('exporter down', { up: '0+0x2300' }, [expect('TappixBackupMonitoringMissing', '15m', true)]),
    fixture('parse error', { node_textfile_scrape_error: '1+0x2300' }, [expect('TappixBackupMonitoringMissing', '15m', true)]),
    fixture('missing status', { [metric('last_success')]: null }, [expect('TappixBackupMonitoringMissing', '15m', true, false)]),
  ];
  writeFileSync(join(dir, 'rules.json'), JSON.stringify({ rule_files: ['/rules/backup-alerts.yml'], evaluation_interval: '1m', tests }));
  const output = docker('run', '--rm', '--network', 'none', '--entrypoint', '/bin/promtool',
    '-v', `${resolve('infrastructure/monitoring/backup-alerts.yml')}:/rules/backup-alerts.yml:ro`,
    '-v', `${dir}:/tests:ro`, 'prom/prometheus:v3.5.0', 'test', 'rules', '/tests/rules.json');
  assert.match(output, /SUCCESS/);
});

test('real exporter reads atomic status files with no host access or public bind', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-backup-exporter-'));
  chmodSync(dir, 0o755);
  const name = `tappix-backup-exporter-${randomUUID()}`;
  t.after(() => {
    try { docker('rm', '-f', name); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  recordBackupStatus(dir, 'start', 'disabled', 100);
  recordBackupStatus(dir, 'success', 'enabled', 110);
  docker('run', '--rm', '-d', '--name', name, '--label', 'tappix.test=backup-metrics',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '-p', '127.0.0.1::9100', '-v', `${dir}:/backup-metrics:ro`, 'prom/node-exporter:v1.12.1@sha256:1b4e4438faca4dd7e001dd445d161a4a2091b0fededa84093b3a8dfeae1f1be0',
    '--collector.disable-defaults', '--collector.textfile', '--collector.textfile.directory=/backup-metrics', '--web.disable-exporter-metrics');
  const binding = docker('port', name, '9100/tcp').trim();
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  let body;
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`http://${binding}/metrics`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) { body = await response.text(); break; }
    } catch { /* Wait for the disposable exporter only. */ }
    await sleep(250);
  }
  assert.match(body ?? '', /^tappix_backup_last_offsite_success_timestamp_seconds 110$/m);
  assert.match(body, /^node_textfile_scrape_error 0$/m);
  assert.doesNotMatch(body, /^node_(cpu|filesystem|network)_/m);
  recordBackupStatus(dir, 'start', 'disabled', 120);
  recordBackupStatus(dir, 'failure', 'enabled', 130);
  body = await (await fetch(`http://${binding}/metrics`, { signal: AbortSignal.timeout(1000) })).text();
  assert.match(body, /^tappix_backup_last_run_success 0$/m);
  assert.match(body, /^tappix_backup_last_offsite_success_timestamp_seconds 110$/m);
});
