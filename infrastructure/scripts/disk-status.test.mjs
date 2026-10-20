import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordDiskStatus } from './disk-status.mjs';

test('disk status collects actual capacity without exposing paths', t => {
  const dir=mkdtempSync(join(tmpdir(),'tappix-disk-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  recordDiskStatus(dir,{data:dir,backups:dir},100);
  const body=readFileSync(join(dir,'tappix-disk.prom'),'utf8');
  assert.match(body,/tappix_disk_size_bytes\{target="data"\} [1-9]\d*/);
  assert.match(body,/tappix_disk_last_success_timestamp_seconds 100/);
  assert(!body.includes(dir));
});

test('invalid targets and unsafe output fail without replacing last successful sample', t => {
  const dir=mkdtempSync(join(tmpdir(),'tappix-disk-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  recordDiskStatus(dir,{data:dir},100);
  const path=join(dir,'tappix-disk.prom'),previous=readFileSync(path,'utf8');
  for(const targets of [{}, {'bad"\nlabel':dir},{data:'relative'},{data:join(dir,'missing')}]) {
    assert.throws(()=>recordDiskStatus(dir,targets,101));
    assert.equal(readFileSync(path,'utf8'),previous);
  }
  const link=join(dir,'link');symlinkSync(dir,link);
  assert.throws(()=>recordDiskStatus(link,{data:dir},101));
  chmodSync(dir,0o777);
  assert.throws(()=>recordDiskStatus(dir,{data:dir},101));
});
