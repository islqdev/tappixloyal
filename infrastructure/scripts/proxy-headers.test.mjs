import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';

test('proxy preserves nonce CSP and permits same-origin camera without duplicate policies', { timeout: 90000 }, async t => {
  const id = `tappix-headers-${randomUUID()}`;
  const upstream = id + '-upstream', proxy = id + '-proxy';
  const docker = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  docker(['network', 'create', id]);
  t.after(() => {
    for (const name of [proxy, upstream]) { try { docker(['rm', '-f', name]); } catch {} }
    docker(['network', 'rm', id]);
  });
  const nonce = "default-src 'self'; script-src 'nonce-fixture' 'strict-dynamic'; frame-ancestors 'self'";
  const fixture = `const http=require('node:http'); const body='fixture'.repeat(400); for(const port of [3000,8080])http.createServer((req,res)=>{res.setHeader('Content-Type','text/plain; charset=utf-8');if(port===3000){res.setHeader('Content-Security-Policy',${JSON.stringify(nonce)});res.setHeader('Permissions-Policy','camera=(self), microphone=(), geolocation=()');}res.end(body);}).listen(port,'0.0.0.0');`;
  docker(['run', '-d', '--name', upstream, '--network', id, '--network-alias', 'web', '--network-alias', 'api', 'node:22-alpine', 'node', '-e', fixture]);
  docker(['run', '-d', '--name', proxy, '--network', id, '-p', '127.0.0.1::80', '--mount', `type=bind,source=${resolve('infrastructure/nginx/nginx.conf')},target=/etc/nginx/nginx.conf,readonly`, 'nginx:1.29-alpine']);
  const port = JSON.parse(docker(['inspect', proxy]))[0].NetworkSettings.Ports['80/tcp'][0].HostPort;
  let response;
  for (let i = 0; i < 60; i++) {
    response = await fetch(`http://127.0.0.1:${port}/login`).catch(() => null);
    if (response?.ok) break;
    await new Promise(r => setTimeout(r, 250));
  }
  assert.ok(response?.ok, 'proxy and fixture did not become ready');
  assert.equal(response.headers.get('content-security-policy'), nonce, 'nonce policy must be preserved exactly once');
  assert.equal(response.headers.get('permissions-policy'), 'camera=(self), microphone=(), geolocation=()', 'camera must not be forbidden or policies duplicated');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('content-encoding'), 'gzip', 'text responses should be compressed by nginx');
  const api = await fetch(`http://127.0.0.1:${port}/api/probe`);
  assert.equal(api.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'", 'responses without an upstream CSP need a restrictive fallback');
});
