import { constants, openSync, closeSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyArchive, verifyBackup } from './verify-production-backup.mjs';

export async function verifyFullBackup(path, image) {
  if (!/^(?:[A-Za-z0-9][A-Za-z0-9./:_-]*@)?sha256:[a-f0-9]{64}$/.test(image || '')) throw Error('Pinned backup image required.');
  const archive=await verifyArchive(path);
  const work=mkdtempSync(join(tmpdir(),'tappix-bundle-restore-'));
  const name=`tappix-bundle-restore-${randomUUID()}`;
  let fd;
  let databaseCleanup;
  const cleanup = () => {
    try { databaseCleanup?.(); }
    finally {
      try {
        if (fd!==undefined) { closeSync(fd); fd=undefined; }
      } finally {
        try { spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:30000}); }
        finally { rmSync(work,{recursive:true,force:true}); }
      }
    }
  };
  const interrupted = signal => {
    try { cleanup(); }
    catch { console.error('Full backup cleanup failed; operator review required.'); }
    finally { process.exit(signal === 'SIGTERM' ? 143 : 130); }
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    if (/[,\r\n]/.test(work)) throw Error('Unsafe restore directory.');
    fd=openSync(archive,constants.O_RDONLY|constants.O_NOFOLLOW);
    const result=spawnSync('docker',['run','--rm','-i','--name',name,'--network','none','--read-only',
      '--cap-drop=ALL','--security-opt=no-new-privileges','--memory=512m','--cpus=1',
      '--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${work},target=/restore`,
      image,'restore','/restore/new'],{stdio:[fd,'ignore','ignore'],timeout:125*60*1000});
    if (result.error || result.status!==0) throw Error('Bundle integrity or extraction failed.');
    const manifest=JSON.parse(readFileSync(join(work,'new/manifest.json'),'utf8'));
    const dump=join(work,'new/database.dump');
    const { createReadStream }=await import('node:fs');
    const hash=createHash('sha256');for await (const chunk of createReadStream(dump)) hash.update(chunk);
    writeFileSync(`${dump}.sha256`,`${hash.digest('hex')}  ${dump}\n`,{mode:0o600});
    const database=await verifyBackup(dump,undefined,{
      files:manifest.files,
      registerCleanup: callback => { databaseCleanup=callback; },
    });
    const version=String(database.snapshot.migrations);
    if (!/^\d+$/.test(version) || !Number.isSafeInteger(manifest.migration) ||
        manifest.migration<0 || BigInt(version)!==BigInt(manifest.migration)) throw Error('Bundle migration mismatch.');
    return {status:'passed',uploadedFiles:manifest.files.length,database};
  } finally {
    try { cleanup(); }
    finally {
      process.removeListener('SIGINT', interrupted);
      process.removeListener('SIGTERM', interrupted);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await verifyFullBackup(process.argv[2],process.env.TAPPIX_BACKUP_IMAGE),null,2)); }
  catch { console.error('Full backup verification failed. No live data was restored.'); process.exitCode=1; }
}
