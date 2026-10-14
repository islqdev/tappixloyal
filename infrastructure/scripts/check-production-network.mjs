import { pathToFileURL } from 'node:url';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Accept resolved Compose JSON only. Never include config values in diagnostics:
// the same document contains interpolated runtime credentials.
export function checkProductionNetwork(config) {
  const errors = new Set();
  if (!object(config) || !object(config.services)) return ['Resolved Compose services are required.'];
  for (const name of ['caddy', 'api', 'web']) {
    if (!object(config.services[name])) errors.add('Required production service is missing.');
  }
  for (const [name, service] of Object.entries(config.services)) {
    if (!object(service)) { errors.add('Invalid service definition.'); continue; }
    if (service.environment !== undefined && !object(service.environment)) {
      errors.add('Environment must use resolved Compose syntax.');
    } else if (service.environment && Object.hasOwn(service.environment, 'MIGRATION_DATABASE_URL')) {
      errors.add('Migration credentials must not be passed to runtime services.');
    }
    if (service.network_mode || service.privileged || service.pid === 'host' || service.ipc === 'host') {
      errors.add('Host networking, host namespaces and privileged services are forbidden.');
    }
    if ((service.cap_add ?? []).some(cap => !['NET_BIND_SERVICE', 'CAP_NET_BIND_SERVICE'].includes(cap))) {
      errors.add('Unreviewed additional container capabilities are forbidden.');
    }
    for (const mount of service.volumes ?? []) {
      if (!object(mount)) { errors.add('Volumes must use resolved Compose syntax.'); continue; }
      if ([mount.source, mount.target].some(path => typeof path === 'string' && /(^|\/)docker\.sock$/.test(path))) {
        errors.add('The Docker socket must not be mounted into application services.');
      }
    }
    const ports = service.ports ?? [];
    if (!Array.isArray(ports)) { errors.add('Invalid port definitions.'); continue; }
    if (name !== 'caddy' && ports.length) errors.add('Only Caddy may publish ports; API, data and monitoring services must remain private.');
    if (name === 'caddy') {
      const required = new Set(['80', '443']);
      for (const port of ports) {
        if (!object(port) || (port.protocol ?? 'tcp') !== 'tcp' ||
          !['80', '443'].includes(String(port.published)) || String(port.target) !== String(port.published)) {
          errors.add('Caddy may publish only matching TCP ports 80 and 443.');
        } else required.delete(String(port.published));
      }
      if (required.size) errors.add('Caddy must publish both HTTP and HTTPS.');
    }
  }
  if (config.networks !== undefined && !object(config.networks)) errors.add('Invalid network definitions.');
  else for (const network of Object.values(config.networks ?? {})) {
    if (!object(network) || network.external || (network.driver && network.driver !== 'bridge') ||
      Object.keys(network.driver_opts ?? {}).length) {
      errors.add('External networks, non-bridge drivers and custom driver options require a separate security review.');
    }
  }
  return [...errors];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 4 * 1024 * 1024) throw new Error('Too large');
    }
    const errors = checkProductionNetwork(JSON.parse(input));
    if (errors.length) { console.error(errors.join('\n')); process.exitCode = 2; }
    else console.log('Production network contract passed: only Caddy TCP 80/443 are published. Host/provider firewall and DDoS protection still need external verification.');
  } catch {
    console.error('Invalid or incomplete resolved Compose JSON; deployment refused.');
    process.exitCode = 2;
  }
}
