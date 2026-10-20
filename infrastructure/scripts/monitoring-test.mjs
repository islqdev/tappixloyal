import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// All targets and Telegram responses are test fixtures. No application is stopped.
const root = resolve(import.meta.dirname, '../..');
const config = join(root, 'infrastructure/monitoring');
const work = mkdtempSync(join(tmpdir(), 'tappix-monitoring-test-'));
// This directory contains synthetic fixtures only, read by non-root containers.
chmodSync(work, 0o755);
const containers = [];
const messages = [];
let responseMode = 'ok';
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/bot')) {
    let body = '';
    for await (const chunk of req) body += chunk;
    messages.push(JSON.parse(body));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, result: { message_id: messages.length, date: 1, chat: { id: 123, type: 'private' }, text: 'test' } }));
    return;
  }
  res.statusCode = responseMode === 'down' ? 503 : responseMode === 'redirect' ? 302 : 200;
  if (responseMode === 'redirect') res.setHeader('Location', '/login');
  res.end(responseMode === 'ok' ? (req.url === '/health' ? '{"data":{"status":"ok"}}' : '<h1>Tappix</h1>') : 'unavailable');
});
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120000 });
const until = async (check, label) => {
  for (let i = 0; i < 60; i++) {
    try { if (await check()) return; } catch { /* Container may still be starting. */ }
    await sleep(500);
  }
  throw new Error(`Timeout: ${label}`);
};
function start(image, port, args, mounts) {
  const id = docker('run', '--rm', '-d', '--label', 'tappix.test=monitoring',
    '--add-host', 'host.docker.internal:host-gateway', '-p', `127.0.0.1::${port}`,
    ...mounts.flatMap(([from, to]) => ['-v', `${from}:${to}:ro`]), image, ...args).trim();
  containers.push(id);
  const binding = docker('port', id, `${port}/tcp`).trim();
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  return `http://${binding}`;
}

try {
  await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
  const mock = `http://host.docker.internal:${server.address().port}`;
  writeFileSync(join(work, 'token'), '123:test-only-not-a-secret');
  writeFileSync(join(work, 'chat'), '123');
  writeFileSync(join(work, 'metrics'), 'test-only');
  writeFileSync(join(work, 'targets.json'), JSON.stringify([
    { targets: ['https://example.test/welcome'], labels: { probe_module: 'public_web' } },
  ]));
  const amConfig = readFileSync(join(config, 'alertmanager.yml'), 'utf8')
    .replace('group_wait: 30s', 'group_wait: 1s')
    .replace('group_interval: 5m', 'group_interval: 1s')
    .replace('bot_token_file:', `api_url: ${mock}\n        bot_token_file:`);
  writeFileSync(join(work, 'alertmanager.yml'), amConfig);
  const fixtures = [
    { name: 'TappixEndpointDown', series: 'probe_success{job="tappix-web",instance="web"}', values: '1 0 0 0 1 1', at: '3m', labels: { job: 'tappix-web', instance: 'web' }, severity: 'critical', summary: 'Tappix endpoint is unavailable', description: 'web failed HTTP, content or TLS checks for two minutes. Check DNS, proxy and /health.', anchor: 'endpoint-down' },
    { name: 'TappixProbeMissing', series: 'up{job="tappix-web",instance="web"}', values: '1 0 0 0 1 1', at: '3m', labels: { job: 'tappix-web', instance: 'web' }, severity: 'critical', summary: 'Tappix availability probe is not reporting', description: 'Check the blackbox container and Prometheus targets; this is a monitoring failure, not proof of an application outage.', anchor: 'monitoring-down' },
    { name: 'TappixAlertmanagerDown', series: 'up{job="alertmanager",instance="am"}', values: '1 0 0 0 1 1', at: '3m', labels: { job: 'alertmanager', instance: 'am' }, severity: 'critical', summary: 'Alertmanager is unavailable', description: 'This alert cannot reliably use the failed receiver. Check the independent external monitor and alertmanager logs.', anchor: 'monitoring-down' },
    { name: 'TappixTLSExpiring', series: 'probe_ssl_earliest_cert_expiry{job="tappix-public",instance="site"}', values: '86400+0x35', at: '30m', labels: { job: 'tappix-public', instance: 'site' }, extra: [{ series: 'probe_success{job="tappix-public",instance="site"}', values: '1+0x35' }], severity: 'warning', summary: 'Tappix TLS certificate expires in less than seven days', description: 'Check Caddy renewal, ACME reachability and DNS before HTTPS expires.', anchor: 'tls-expiring' },
    { name: 'TappixNotificationFailures', series: 'alertmanager_notifications_failed_total{integration="telegram"}', values: '0 1 2 3 4 5', at: '3m', labels: {}, severity: 'warning', summary: 'Alert notifications are failing', description: 'Check receiver credentials, chat access and outbound connectivity; verify through an independent channel.', anchor: 'monitoring-down' },
  ];
  const tests = fixtures.map(f => ({
    name: f.name, interval: '1m',
    input_series: [{ series: f.series, values: f.values }, ...(f.extra || [])],
    alert_rule_test: [
      { eval_time: f.at, alertname: f.name, exp_alerts: [{ exp_labels: { ...f.labels, severity: f.severity }, exp_annotations: { summary: f.summary, description: f.description, runbook_url: `docs/runbooks/tappix-alerts.md#${f.anchor}` } }] },
      ...(f.at === '3m' && f.name !== 'TappixNotificationFailures' ? [
        { eval_time: '1m', alertname: f.name, exp_alerts: [] },
        { eval_time: '5m', alertname: f.name, exp_alerts: [] },
      ] : []),
    ],
  }));
  tests.push({ name: 'brief failure does not page', interval: '1m', input_series: [{ series: 'probe_success{job="tappix-web",instance="web"}', values: '1 0 1 1 1' }], alert_rule_test: [{ eval_time: '3m', alertname: 'TappixEndpointDown', exp_alerts: [] }] });
  writeFileSync(join(work, 'rules.json'), JSON.stringify({ rule_files: ['/etc/prometheus/probe-alerts.yml'], evaluation_interval: '1m', tests }));
  for (const file of ['prometheus.yml', 'prometheus-external.yml']) {
    console.log(docker('run', '--rm', '--entrypoint', '/bin/promtool',
      ...['prometheus.yml', 'prometheus-external.yml', 'alerts.yml', 'probe-alerts.yml', 'backup-alerts.yml', 'disk-alerts.yml'].flatMap(name => ['-v', `${config}/${name}:/etc/prometheus/${name}:ro`]), '-v', `${work}/metrics:/run/secrets/metrics_token:ro`,
      '-v', `${work}/targets.json:/etc/prometheus/public-targets.json:ro`,
      'prom/prometheus:v3.5.0', 'check', 'config', `/etc/prometheus/${file}`));
  }
  console.log(docker('run', '--rm', '--entrypoint', '/bin/promtool', '-v', `${config}:/etc/prometheus:ro`, '-v', `${work}:/tests:ro`, 'prom/prometheus:v3.5.0', 'test', 'rules', '/tests/rules.json'));
  const mounts = [[join(work, 'alertmanager.yml'), '/etc/alertmanager/alertmanager.yml'], [join(work, 'token'), '/run/secrets/alert_telegram_token'], [join(work, 'chat'), '/run/secrets/alert_telegram_chat_id']];
  console.log(docker('run', '--rm', '--entrypoint', '/bin/amtool', ...mounts.flatMap(([a, b]) => ['-v', `${a}:${b}:ro`]), 'prom/alertmanager:v0.34.1', 'check-config', '/etc/alertmanager/alertmanager.yml'));
  const am = start('prom/alertmanager:v0.34.1', 9093, ['--config.file=/etc/alertmanager/alertmanager.yml', '--cluster.listen-address='], mounts);
  const bb = start('prom/blackbox-exporter:v0.29.0', 9115, ['--config.file=/etc/blackbox/blackbox.yml'], [[join(config, 'blackbox.yml'), '/etc/blackbox/blackbox.yml']]);
  await until(async () => (await fetch(`${am}/-/ready`)).ok, 'Alertmanager ready');
  await until(async () => (await fetch(`${bb}/metrics`)).ok, 'blackbox ready');
  for (const module of ['health', 'web']) {
    for (const [mode, expected] of [['ok', 1], ['down', 0], ['wrong-body', 0], ['redirect', 0]]) {
      responseMode = mode;
      const query = new URLSearchParams({ module, target: `${mock}/${module === 'health' ? 'health' : 'welcome'}` });
      const body = await (await fetch(`${bb}/probe?${query}`)).text();
      assert.match(body, new RegExp(`^probe_success ${expected}$`, 'm'), `${module}: ${mode}`);
    }
  }
  responseMode = 'ok';
  const plain = await (await fetch(`${bb}/probe?${new URLSearchParams({ module: 'public_health', target: `${mock}/health` })}`)).text();
  assert.match(plain, /^probe_success 0$/m, 'public probe must reject plain HTTP');
  const startsAt = new Date(Date.now() - 10000).toISOString();
  const alert = { labels: { alertname: 'TappixEndpointDown', severity: 'critical', job: 'test' }, annotations: { summary: 'Test outage', description: 'No real incident', runbook_url: 'docs/runbooks/tappix-alerts.md#endpoint-down' }, startsAt, endsAt: new Date(Date.now() + 60000).toISOString() };
  const send = async value => assert.equal((await fetch(`${am}/api/v2/alerts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([value]) })).ok, true);
  await send(alert);
  await until(() => messages.some(m => m.text.includes('FIRING')), 'firing notification');
  await send({ ...alert, endsAt: new Date(Date.now() - 1000).toISOString() });
  await until(() => messages.some(m => m.text.includes('RESOLVED')), 'recovery notification');
  const backupAlert = { ...alert, labels: { alertname: 'TappixBackupFailed', severity: 'critical', job: 'tappix-backups' },
    annotations: { summary: 'Tappix backup job failed', runbook_url: 'docs/runbooks/offsite-backups.md#backup-alerts' },
    endsAt: new Date(Date.now() + 60000).toISOString() };
  await send(backupAlert);
  await until(() => messages.some(m => m.text.includes('TappixBackupFailed') && m.text.includes('FIRING')), 'backup failure notification');
  await send({ ...backupAlert, endsAt: new Date(Date.now() - 1000).toISOString() });
  await until(() => messages.some(m => m.text.includes('TappixBackupFailed') && m.text.includes('RESOLVED')), 'backup recovery notification');
  assert(messages.every(m => String(m.chat_id) === '123'));
  console.log('PASS: rules, config, HTTP/content/redirect/TLS checks, endpoint and backup Telegram mock FIRING + RESOLVED');
} finally {
  for (const id of containers) docker('stop', '-t', '1', id);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  rmSync(work, { recursive: true });
}
