import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { recordBackupStatus } from './backup-status.mjs';
import { recordDiskStatus } from './disk-status.mjs';

// An explicit opt-in is required: this drill sends real outage/recovery messages.
const backupDrill=process.argv[2]==='--send-real-backup-telegram';
if (!backupDrill && process.argv[2] !== '--send-real-telegram') {
  console.error('Use --send-real-telegram or --send-real-backup-telegram for real TEST messages to the operations chat.');
  process.exit(1);
}
const root = resolve(import.meta.dirname, '../..');
const config = join(root, 'infrastructure/monitoring');
const secrets = join(root, 'infrastructure/secrets');
const run = `tappix-alert-drill-${randomUUID()}`;
const work = join(root, 'artifacts', run);
const label = 'tappix.qa.alert-drill';
const names = [];
let networkAttempted = false;
let cleaning = false;
const report = { run, status: 'running', events: [], cleanupFailures: [], scope: 'Disposable HTTP service; not a production VPS, DNS or TLS outage' };
if(backupDrill)report.scope='Disposable backup failure and synthetic stale/low-space metrics; real Telegram delivery. Rule holds shortened to 15s; production hold times covered by promtool tests. Not an offsite backup or real full disk.';
const sources = backupDrill?['alertmanager.yml','backup-alerts.yml','disk-alerts.yml']:['alertmanager.yml', 'probe-alerts.yml', 'blackbox.yml'];
const hash = name => createHash('sha256').update(readFileSync(join(config, name))).digest('hex');
report.sourceHashes = Object.fromEntries(sources.map(name => [name, hash(name)]));
mkdirSync(work, { recursive: true, mode: 0o700 });
function record(event, values = {}) {
  const item = { event, at: new Date().toISOString(), ...values };
  report.events.push(item);
  writeFileSync(join(work, 'result.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(item));
}
function docker(...args) {
  try { return execFileSync('docker', args, { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error(`Docker ${args[0]} failed; raw output suppressed to protect credentials.`); }
}
function cleanup() {
  if (cleaning) return;
  cleaning = true;
  for (const name of [...names].reverse()) {
    try {
      const found = docker('ps', '-aq', '--filter', `name=^/${name}$`);
      if (!found) continue;
      assert.equal(docker('inspect', '--format', `{{ index .Config.Labels "${label}" }}`, name), run);
      docker('rm', '-f', '-v', name);
    } catch { report.cleanupFailures.push(name); }
  }
  if (networkAttempted) {
    try {
      const found = docker('network', 'ls', '-q', '--filter', `name=^${run}$`);
      if (found) {
        assert.equal(docker('network', 'inspect', '--format', `{{ index .Labels "${label}" }}`, run), run);
        docker('network', 'rm', run);
      }
    } catch { report.cleanupFailures.push(run); }
  }
  if (report.cleanupFailures.length) report.status = 'failed';
  writeFileSync(join(work, 'result.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  report.status = 'interrupted';
  cleanup();
  process.exit(1);
});
function start(alias, image, args, mounts = [], port) {
  const name = `${run}-${alias}`;
  names.push(name);
  docker('run', '-d', '--pull=never', '--name', name, '--label', `${label}=${run}`,
    '--network', run, '--network-alias', alias, '--restart=no', '--memory=256m', '--cpus=0.5',
    '--pids-limit=128', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only',
    // The Caddy image binary carries this file capability, even on port 8080.
    ...(alias === 'target' ? ['--cap-add=NET_BIND_SERVICE', '-e', 'XDG_CONFIG_HOME=/tmp', '-e', 'XDG_DATA_HOME=/tmp'] : []),
    '--user', `${process.getuid()}:${process.getgid()}`,
    '--tmpfs', '/tmp:rw,nosuid,size=32m,mode=1777',
    '--tmpfs', '/prometheus:rw,nosuid,size=64m,mode=1777',
    '--tmpfs', '/alertmanager:rw,nosuid,size=16m,mode=1777',
    '--log-opt', 'max-size=1m', '--log-opt', 'max-file=1',
    ...(port ? ['-p', `127.0.0.1::${port}`] : []),
    ...mounts.flatMap(([source, target]) => ['--mount', `type=bind,src=${source},dst=${target},readonly`]),
    image, ...args);
  if (!port) return name;
  const binding = docker('port', name, `${port}/tcp`);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  return `http://${binding}`;
}
async function request(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  assert(response.ok, 'Monitoring endpoint returned an error');
  return response;
}
async function until(check, event, timeout = 60000) {
  const started = Date.now();
  let lastProgress = started;
  while (Date.now() - started < timeout) {
    try { if (await check()) { record(event, { elapsedSeconds: Math.round((Date.now() - started) / 1000) }); return; } }
    catch { /* Readiness and scrape state may not be available yet. */ }
    if (Date.now() - lastProgress >= 30000) {
      record('waiting', { for: event, elapsedSeconds: Math.round((Date.now() - started) / 1000) });
      lastProgress = Date.now();
    }
    await sleep(2000);
  }
  throw new Error(`Timed out: ${event}`);
}
try {
  for (const file of ['alert_telegram_token', 'alert_telegram_chat_id']) {
    const info = statSync(join(secrets, file));
    assert(info.isFile() && info.size < 4096 && !(info.mode & 0o077), 'Secrets must be private files (0600)');
  }
  const original = readFileSync(join(config, 'alertmanager.yml'), 'utf8');
  assert(original.includes('Tappix | {{ .Status | toUpper }}'));
  let receiver=original.replace('Tappix | {{ .Status | toUpper }}', 'Tappix | TEST DRILL | {{ .Status | toUpper }}');
  if(backupDrill)receiver=receiver.replace('group_wait: 30s','group_wait: 5s').replace('group_interval: 5m','group_interval: 15s');
  writeFileSync(join(work, 'alertmanager.yml'), receiver);
  writeFileSync(join(work, 'Caddyfile'), '{\n admin off\n auto_https off\n}\n:8080 {\n respond "Tappix drill healthy" 200\n}\n');
  const prom = {
    global: { scrape_interval: '15s', evaluation_interval: '15s', external_labels: { environment: 'test-drill' } },
    rule_files: ['/etc/prometheus/probe-alerts.yml'],
    alerting: { alertmanagers: [{ static_configs: [{ targets: ['alertmanager:9093'] }] }] },
    scrape_configs: [{ job_name: 'tappix-web', metrics_path: '/probe', params: { module: ['web'] },
      static_configs: [{ targets: ['http://target:8080/welcome'] }], relabel_configs: [
        { source_labels: ['__address__'], target_label: '__param_target' },
        { source_labels: ['__param_target'], target_label: 'instance' },
        { target_label: '__address__', replacement: 'blackbox:9115' },
      ] }],
  };
  const metrics=join(work,'metrics');
  if(backupDrill){
    mkdirSync(metrics,{mode:0o700});
    recordBackupStatus(metrics,'start');
    recordBackupStatus(metrics,'success','enabled');
    recordDiskStatus(metrics,{data:work});
    prom.rule_files=['/etc/prometheus/backup-alerts.yml','/etc/prometheus/disk-alerts.yml'];
    prom.scrape_configs=[{job_name:'tappix-backups',static_configs:[{targets:['backup-metrics:9100']}]}];
    for(const file of ['backup-alerts.yml','disk-alerts.yml']){
      writeFileSync(join(work,file),readFileSync(join(config,file),'utf8').replace(/for: \d+m/g,'for: 15s'));
    }
  }
  writeFileSync(join(work, 'prometheus.json'), JSON.stringify(prom, null, 2));
  networkAttempted = true;
  docker('network', 'create', '--label', `${label}=${run}`, run);
  const target = backupDrill?null:start('target', 'caddy:2.10-alpine', ['caddy', 'run', '--config', '/etc/caddy/Caddyfile'], [[join(work, 'Caddyfile'), '/etc/caddy/Caddyfile']]);
  const am = start('alertmanager', 'prom/alertmanager:v0.34.1', ['--config.file=/etc/alertmanager/alertmanager.yml', '--storage.path=/alertmanager', '--cluster.listen-address='], [
    [join(work, 'alertmanager.yml'), '/etc/alertmanager/alertmanager.yml'],
    ...['alert_telegram_token', 'alert_telegram_chat_id'].map(file => [join(secrets, file), `/run/secrets/${file}`]),
  ], 9093);
  if(backupDrill)start('backup-metrics','prom/node-exporter:v1.12.1@sha256:1b4e4438faca4dd7e001dd445d161a4a2091b0fededa84093b3a8dfeae1f1be0',
    ['--collector.disable-defaults','--collector.textfile','--collector.textfile.directory=/metrics','--web.disable-exporter-metrics'],[[metrics,'/metrics']]);
  else start('blackbox', 'prom/blackbox-exporter:v0.29.0', ['--config.file=/etc/blackbox/blackbox.yml'], [[join(config, 'blackbox.yml'), '/etc/blackbox/blackbox.yml']]);
  const pm = start('prometheus', 'prom/prometheus:v3.5.0', ['--config.file=/etc/prometheus/prometheus.json', '--storage.tsdb.path=/prometheus', '--storage.tsdb.retention.time=1h'], [
    [join(work, 'prometheus.json'), '/etc/prometheus/prometheus.json'],
    ...(backupDrill?['backup-alerts.yml','disk-alerts.yml'].map(file=>[join(work,file),`/etc/prometheus/${file}`]):[[join(config, 'probe-alerts.yml'), '/etc/prometheus/probe-alerts.yml']]),
  ], 9090);
  async function query(expression) {
    const data = await (await request(`${pm}/api/v1/query?${new URLSearchParams({ query: expression })}`)).json();
    assert.equal(data.status, 'success');
    return data.data.result;
  }
  async function probe(value) {
    const values = await query('probe_success{job="tappix-web"}');
    return values.length === 1 && Number(values[0].value[1]) === value;
  }
  async function notifications() {
    const body = await (await request(`${am}/metrics`)).text();
    const sum = metric => body.split('\n').filter(line => line.startsWith(`${metric}{`) && line.includes('integration="telegram"'))
      .reduce((total, line) => total + Number(line.slice(line.lastIndexOf(' ') + 1)), 0);
    const attempted = sum('alertmanager_notifications_total');
    const failed = sum('alertmanager_notifications_failed_total');
    return { attempted, failed, successful: attempted - failed };
  }
  await until(async () => (await request(`${am}/-/ready`)).ok, 'alertmanager-ready');
  if(backupDrill){
    await until(async()=> (await query('up{job="tappix-backups"}')).some(row=>row.value[1]==='1'),'metrics-ready');
    const healthy=()=>{
      recordBackupStatus(metrics,'start');
      recordBackupStatus(metrics,'success','enabled');
      recordDiskStatus(metrics,{data:work});
    };
    async function exercise(alerts,trigger,name){
      const before=(await notifications()).successful;
      trigger();
      await until(async()=> (await query(`ALERTS{alertstate="firing",alertname=~"${alerts.join('|')}"}`)).length===alerts.length,`${name}-firing`,120000);
      await until(async()=> (await notifications()).successful>=before+alerts.length,`${name}-telegram-firing`,90000);
      healthy();
      await until(async()=> (await query(`ALERTS{alertname=~"${alerts.join('|')}"}`)).length===0,`${name}-recovered`);
      await until(async()=> (await notifications()).successful>=before+2*alerts.length,`${name}-telegram-resolved`,90000);
    }
    await exercise(['TappixBackupFailed'],()=>{
      // Execute the actual backup wrapper with invalid disposable configuration.
      // It must record failure without touching an application database.
      let failed=false;
      try{execFileSync('sh',[join(root,'infrastructure/scripts/backup-production.sh')],{
        env:{...process.env,APP_ENV:'production',DATABASE_URL:'postgres://invalid:invalid@invalid.invalid/invalid',
          BACKUP_DIR:join(work,'tappix-backups'),BACKUP_SCOPE:'full',BACKUP_METRICS_DIR:metrics,
          BACKUP_OFFSITE_ENV_FILE:'',BACKUP_REQUIRE_OFFSITE:'false',TAPPIX_BACKUP_IMAGE:'',
          BACKUP_UPLOADS_VOLUME:'',BACKUP_COMPOSE_PROJECT:'',BACKUP_DOCKER_NETWORK:''},
        stdio:'ignore',timeout:30000});}catch{failed=true;}
      assert(failed,'Disposable backup must fail');
    },'failed-backup');
    await exercise(['TappixBackupStale','TappixOffsiteBackupStale'],()=>{
      const old=Math.floor(Date.now()/1000)-40*3600;
      recordBackupStatus(metrics,'start','disabled',old);
      recordBackupStatus(metrics,'success','enabled',old);
    },'stale-backup');
    await exercise(['TappixDiskSpaceLow','TappixDiskSpaceCritical'],()=>{
      writeFileSync(join(metrics,'tappix-disk.prom'),
        `tappix_disk_size_bytes{target="data"} 100\n`+
        `tappix_disk_available_bytes{target="data"} 4\n`+
        `tappix_disk_last_success_timestamp_seconds ${Math.floor(Date.now()/1000)}\n`);
    },'disk-capacity');
  }else{
  await until(() => probe(1), 'probe-healthy');
  assert.equal((await notifications()).successful, 0);
  docker('stop', '-t', '1', target);
  record('test-service-stopped');
  await until(() => probe(0), 'probe-detected-outage');
  await until(async () => (await query('ALERTS{alertname="TappixEndpointDown",alertstate="pending"}')).length === 1, 'alert-pending');
  await until(async () => (await query('ALERTS{alertname="TappixEndpointDown",alertstate="firing"}')).length === 1, 'alert-firing', 180000);
  await until(async () => (await notifications()).successful === 1, 'telegram-firing-accepted', 90000);
  record('delivery-counters', await notifications());
  docker('start', target);
  record('test-service-restarted');
  await until(() => probe(1), 'probe-recovered');
  await until(async () => (await query('ALERTS{alertname="TappixEndpointDown"}')).length === 0, 'alert-cleared');
  await until(async () => (await notifications()).successful === 2, 'telegram-resolved-accepted', 390000);
  }
  const final = await notifications();
  assert.equal(final.failed, 0, 'Telegram delivery failures occurred');
  for (const file of sources) assert.equal(hash(file), report.sourceHashes[file], 'Production config changed during drill');
  report.status = 'passed';
  report.delivery = final;
  record('passed', { evidence: join(work, 'result.json') });
} catch (error) {
  report.status = 'failed';
  // Only our own bounded messages; never include provider/container log output.
  record('failed', { reason: error instanceof assert.AssertionError ? 'A drill assertion failed' : error.message.startsWith('Docker ') || error.message.startsWith('Timed out:') ? error.message : 'Drill failed; inspect the isolated fixture locally' });
  process.exitCode = 1;
} finally {
  cleanup();
  if (report.cleanupFailures.length) process.exitCode = 1;
}
