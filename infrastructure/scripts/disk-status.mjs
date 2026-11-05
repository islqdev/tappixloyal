import { lstatSync, statfsSync, readFileSync, writeFileSync, renameSync, unlinkSync, chmodSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function recordDiskStatus(directory, targets, now=Math.floor(Date.now()/1000)) {
  if (!isAbsolute(directory) || !Number.isSafeInteger(now) || now<=0 ||
      !targets || Array.isArray(targets) || Object.keys(targets).length<1 || Object.keys(targets).length>16) throw Error('Invalid disk status configuration.');
  const info=lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid!==process.getuid() || (info.mode&0o022)) throw Error('Unsafe metrics directory.');
  const metrics=[];
  for (const [name,path] of Object.entries(targets)) {
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || typeof path!=='string' || !isAbsolute(path)) throw Error('Invalid disk target.');
    const fs=statfsSync(path,{bigint:true});
    if(fs.blocks<=0n || fs.bsize<=0n || fs.bavail<0n || fs.bavail>fs.blocks || fs.files<0n || fs.ffree<0n || fs.ffree>fs.files) throw Error('Invalid filesystem statistics.');
    const values={size_bytes:fs.blocks*fs.bsize,available_bytes:fs.bavail*fs.bsize,inodes:fs.files,inodes_free:fs.ffree};
    for(const [field,value] of Object.entries(values)) metrics.push(`tappix_disk_${field}{target="${name}"} ${value}`);
  }
  metrics.push(`tappix_disk_last_success_timestamp_seconds ${now}`);
  const destination=join(directory,'tappix-disk.prom'),temporary=`${destination}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary,metrics.join('\n')+'\n',{flag:'wx',mode:0o644});
    chmodSync(temporary,0o644);
    renameSync(temporary,destination);
  } finally {
    try{unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv.length!==4)throw Error('Expected metrics directory and config file.');
    const info=lstatSync(process.argv[3]);
    if(!info.isFile() || info.isSymbolicLink() || info.size>8192 || (info.mode&0o022) || ![0,process.getuid()].includes(info.uid))throw Error('Unsafe configuration.');
    recordDiskStatus(process.argv[2],JSON.parse(readFileSync(process.argv[3],'utf8')));
  }catch{console.error('Disk status failed; check configured paths. Previous sample remains stale.');process.exitCode=1;}
}
