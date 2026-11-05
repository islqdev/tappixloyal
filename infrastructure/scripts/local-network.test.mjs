import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import test from 'node:test';

const fixtureSecrets = {
  JWT_SECRET: 'local-network-fixture-signing-key-not-for-runtime',
  INTEGRATION_ENCRYPTION_KEY: 'local-network-fixture-encryption-key-not-for-runtime',
};

test('local service publications are loopback-only, including API port overrides', () => {
  const config = JSON.parse(execFileSync('docker', ['compose', 'config', '--format', 'json', '--no-env-resolution'], {
    env: { ...process.env, ...fixtureSecrets, API_PORT: '19080' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }));
  for (const service of ['api', 'postgres', 'redis', 'mailpit']) {
    assert.ok(config.services[service].ports.length > 0);
    for (const port of config.services[service].ports) assert.equal(port.host_ip, '127.0.0.1', `${service} must not bind publicly`);
  }
});

for (const name of Object.keys(fixtureSecrets)) {
  test(`local compose refuses an empty ${name} instead of using a shared fallback`, () => {
    assert.throws(() => execFileSync('docker', ['compose', '--env-file', '/dev/null', 'config', '--quiet'], {
      env: { ...process.env, ...fixtureSecrets, [name]: '' }, stdio: ['ignore', 'pipe', 'pipe'],
    }), error => error.status !== 0 && String(error.stderr).includes(name));
  });
}

test('local compose passes independent signing and encryption keys to the API', () => {
  const config = JSON.parse(execFileSync('docker', ['compose', '--env-file', '/dev/null', 'config', '--format', 'json', '--no-env-resolution'], {
    env: { ...process.env, ...fixtureSecrets }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }));
  for (const [name, value] of Object.entries(fixtureSecrets)) assert.equal(config.services.api.environment[name], value);
});
