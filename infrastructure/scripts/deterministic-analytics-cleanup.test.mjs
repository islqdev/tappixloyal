import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

function run(t, { exists = false, fail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tappix-analytics-cleanup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'calls');
  writeFileSync(join(dir, 'docker'), `#!/bin/sh
case "$*" in
  *"SELECT 1 FROM companies"*) [ "$FAKE_EXISTS" != 1 ] || echo 1; exit 0 ;;
esac
cat >> "$FAKE_LOG"
`, { mode: 0o700 });
  writeFileSync(join(dir, 'curl'), `#!/bin/sh
cookie_file=
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-c" ]; then
    shift
    cookie_file=$1
  fi
  shift
done
if [ -n "$cookie_file" ]; then
  printf '%s\\n' 'localhost FALSE / FALSE 0 tappix_access fake-token' > "$cookie_file"
fi
echo "{}"
`, { mode: 0o700 });
  writeFileSync(join(dir, 'jq'), '#!/bin/sh\n[ "$FAKE_FAIL" != 1 ] || exit 1\necho fake-token\n', { mode: 0o700 });
  const result = spawnSync('sh', ['infrastructure/scripts/deterministic-analytics-test.sh'], {
    encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`,
      TAPPIX_TEST_ENV: '1', APP_ENV: 'development', FAKE_LOG: log,
      FAKE_EXISTS: exists ? '1' : '0', FAKE_FAIL: fail ? '1' : '0' },
  });
  let calls = '';
  try { calls = readFileSync(log, 'utf8'); } catch { /* A refused run does not write. */ }
  return { ...result, calls };
}

test('analytics fixture removes its own company on success', t => {
  const result = run(t);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.calls, /DELETE FROM companies WHERE id='91000000-0000-0000-0000-000000000001'/);
  assert.match(result.calls, /DELETE FROM subscriptions WHERE company_id=/);
});

test('analytics fixture cleans up on assertion failure and preserves failure status', t => {
  const result = run(t, { fail: true });
  assert.notEqual(result.status, 0);
  assert.match(result.calls, /DELETE FROM companies WHERE id=/);
});

test('analytics fixture refuses to overwrite an existing company', t => {
  const result = run(t, { exists: true });
  assert.notEqual(result.status, 0);
  assert.equal(result.calls, '');
});
