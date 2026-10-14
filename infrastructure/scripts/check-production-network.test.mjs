import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkProductionNetwork } from './check-production-network.mjs';

const safe = () => ({ services: {
  caddy: { ports: [80, 443].map(port => ({ target: port, published: String(port), protocol: 'tcp' })) },
  api: { expose: ['8080'] }, web: { expose: ['3000'] },
  prometheus: { expose: ['9090'] }, alertmanager: {}, blackbox: {},
}, networks: { default: { driver: 'bridge' } } });

test('only Caddy publishes HTTP/HTTPS; expose is internal', () => {
  assert.deepEqual(checkProductionNetwork(safe()), []);
});
for (const name of ['api', 'web', 'prometheus']) {
  test(`refuses migration credentials in runtime ${name} without disclosing them`, () => {
    const config = safe();
    config.services[name].environment = { MIGRATION_DATABASE_URL: 'synthetic-migration-secret' };
    assert(checkProductionNetwork(config).length > 0);
    assert(!JSON.stringify(checkProductionNetwork(config)).includes('synthetic-migration-secret'));
  });
}
test('resolved Compose exposes an accidental migration credential from its runtime env file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-runtime-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'runtime.env');
  writeFileSync(file, 'MIGRATION_DATABASE_URL=synthetic-migration-secret\n', { mode: 0o600 });
  const result = spawnSync('docker', ['compose', '--env-file', '.env.production.example', '-f', 'docker-compose.production.yml', 'config', '--format', 'json'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TAPPIX_PRODUCTION_ENV_FILE: file },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, 'Compose must resolve the synthetic fixture');
  const config = JSON.parse(result.stdout);
  assert.equal(config.services.api.environment.MIGRATION_DATABASE_URL, 'synthetic-migration-secret');
  assert(checkProductionNetwork(config).length > 0);
});
for (const service of ['api', 'web', 'postgres', 'redis', 'prometheus', 'alertmanager', 'blackbox', 'backup-metrics']) {
  test(`refuses published ${service} even bound to loopback`, () => {
    const config = safe();
    config.services[service] = { ports: [{ published: '5432', target: 5432, host_ip: '127.0.0.1' }] };
    assert(checkProductionNetwork(config).length > 0);
  });
}
for (const ports of [[], ['80:80', '443:443'], [{ target: 8080, published: '80' }],
  [{ target: 80, published: '80-90' }], [{ target: 443, published: '443', protocol: 'udp' }],
  [...safe().services.caddy.ports, { target: 2019, published: '2019' }]]) {
  test(`refuses missing, raw, remapped or additional public ports: ${JSON.stringify(ports)}`, () => {
    const config = safe(); config.services.caddy.ports = ports;
    assert(checkProductionNetwork(config).length > 0);
  });
}
for (const option of [{ network_mode: 'host' }, { privileged: true }, { pid: 'host' },
  { ipc: 'host' }, { cap_add: ['NET_ADMIN'] }, { volumes: [{ type: 'bind', source: '/var/run/docker.sock', target: '/socket' }] }]) {
  test(`refuses host-boundary escape ${Object.keys(option)[0]}`, () => {
    const config = safe(); Object.assign(config.services.api, option);
    assert(checkProductionNetwork(config).length > 0);
  });
}
for (const network of [{ driver: 'macvlan' }, { driver: 'ipvlan' }, { external: true }, { driver_opts: { arbitrary: 'setting' } }]) {
  test(`refuses unreviewed network ${JSON.stringify(network)}`, () => {
    const config = safe(); config.networks.default = network;
    assert(checkProductionNetwork(config).length > 0);
  });
}
test('rejects absent core services and malformed input without echoing values', () => {
  for (const value of [null, {}, { services: [] }, { services: { caddy: null } }]) assert(checkProductionNetwork(value).length);
  const config = safe(); delete config.services.api;
  assert(checkProductionNetwork(config).length);
  const result = spawnSync(process.execPath, ['infrastructure/scripts/check-production-network.mjs'], {
    input: '{"secret":"synthetic-never-print",', encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert(!`${result.stdout}${result.stderr}`.includes('synthetic-never-print'));
});
test('resolved production Compose satisfies the network contract without live credentials', () => {
  const result = spawnSync('docker', ['compose', '--env-file', '.env.production.example', '-f', 'docker-compose.production.yml', 'config', '--format', 'json'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TAPPIX_PRODUCTION_ENV_FILE: '/dev/null' },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, 'Compose failed to resolve the example configuration');
  assert.deepEqual(checkProductionNetwork(JSON.parse(result.stdout)), []);
});
