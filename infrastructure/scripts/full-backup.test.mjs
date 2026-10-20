import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { databaseSnapshot, verifyBackup } from './verify-production-backup.mjs';
import { verifyFullBackup } from './verify-full-backup.mjs';

test('coordinated database and file backup restores exact rows and bytes on isolated resources', {
 skip: !process.env.TAPPIX_FULL_BACKUP_TEST_IMAGE, timeout: 180000,
}, async t => {
 const image=process.env.TAPPIX_FULL_BACKUP_TEST_IMAGE;
 assert.match(image,/^sha256:[a-f0-9]{64}$/);
 const id=`tappix-full-backup-${randomUUID()}`;const volume=`${id}-uploads`;const pg=`${id}-pg`;
 const root=mkdtempSync(join(tmpdir(),'tappix-full-backup-'));
 const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',timeout:60000,...options});
 const cleanups=[];
 t.after(()=>{for(const clean of cleanups.reverse())clean();rmSync(root,{recursive:true,force:true});});
 docker(['network','create','--internal',id]);cleanups.push(()=>docker(['network','rm',id]));
 docker(['volume','create','--label',`com.docker.compose.project=${id}`,'--label','com.docker.compose.volume=tappix_uploads',volume]);
 cleanups.push(()=>docker(['volume','rm',volume]));
 docker(['run','-d','--name',pg,'--network',id,'--network-alias','db','--tmpfs','/var/lib/postgresql/data',
  '-e','POSTGRES_USER=test','-e','POSTGRES_PASSWORD=isolated-only','-e','POSTGRES_DB=test','postgres:17-alpine']);
 cleanups.push(()=>docker(['rm','-f',pg]));
 let ready=false;
 for(let i=0;i<60;i++) {
  const r=spawnSync('docker',['exec',pg,'pg_isready','-h','127.0.0.1','-U','test'],{encoding:'utf8'});
  if(r.status===0){ready=true;break;}await new Promise(r=>setTimeout(r,300));
 }
 assert(ready,'database readiness');
 const sql=text=>docker(['exec','-i',pg,'psql','-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-U','test','-d','test'],{input:text});
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWhoAAAAASUVORK5CYII=','base64');
 const migrations=readdirSync('apps/api/migrations').filter(f=>f.endsWith('.up.sql')).sort();
 const versions=migrations.map(file=>{const version=file.split('_')[0];assert.match(version,/^\d+$/);return version;});
 const latestVersion=Number(versions.at(-1));
 for(const file of migrations)sql(readFileSync(`apps/api/migrations/${file}`));
 sql(`CREATE TABLE schema_migrations(version bigint NOT NULL,dirty boolean NOT NULL); INSERT INTO schema_migrations VALUES(${latestVersion},false);
 INSERT INTO companies(id,name,slug) VALUES('11111111-1111-1111-1111-111111111111','Backup fixture','backup-fixture');
 INSERT INTO files(company_id,original_name,storage_name,content_type,size_bytes) VALUES('11111111-1111-1111-1111-111111111111','card.png','card.png','image/png',${png.length});`);
 // A real PNG fixture, never a customer's attachment; source data stays disposable.
 const writeUpload=()=>docker(['run','--rm','-i','--network','none','--mount',`type=volume,source=${volume},target=/uploads`,'--entrypoint','sh',image,
  '-c','cat > /uploads/card.png; chown 10001:10001 /uploads/card.png; chmod 640 /uploads/card.png'],{input:png});
 writeUpload();
 docker(['run','--rm','--network','none','--mount',`type=volume,source=${volume},target=/uploads`,'--entrypoint','sh',image,
  '-c','printf unreferenced > /uploads/orphan.txt; chown -R 10001:10001 /uploads; chmod 750 /uploads; chmod 640 /uploads/*']);
 const expected=await databaseSnapshot(pg,'test','test');
 const sqlArchive=join(root,'legacy.sql.gz');
 const sqlDump=docker(['exec',pg,'pg_dump','--clean','--if-exists','--no-owner','--no-privileges','-U','test','test']);
 writeFileSync(sqlArchive,gzipSync(sqlDump),{mode:0o600});
 writeFileSync(`${sqlArchive}.sha256`,createHash('sha256').update(readFileSync(sqlArchive)).digest('hex'),{mode:0o600});
 const sqlCheck=spawnSync('/bin/sh',[resolve('infrastructure/scripts/verify-backup.sh'),sqlArchive],{
  env:{PATH:process.env.PATH},encoding:'utf8',timeout:60000,
 });
 assert.equal(sqlCheck.status,0,sqlCheck.stderr);
 const sqlVerification=JSON.parse(sqlCheck.stdout);
 assert.equal(sqlVerification.sourceCompared,false);
 assert.deepEqual(sqlVerification.snapshot,expected);
 const env={...process.env,APP_ENV:'production',DATABASE_URL:'postgres://test:isolated-only@db:5432/test?sslmode=disable',
  BACKUP_DIR:join(root,'tappix-backups'),BACKUP_SCOPE:'full',BACKUP_REQUIRE_OFFSITE:'false',BACKUP_OFFSITE_ENV_FILE:'',
  BACKUP_METRICS_DIR:'',BACKUP_DOCKER_NETWORK:id,BACKUP_COMPOSE_PROJECT:id,BACKUP_UPLOADS_VOLUME:volume,
  TAPPIX_BACKUP_IMAGE:image,BACKUP_MAX_BYTES:String(64<<20)};
 const run=()=>spawnSync('/bin/sh',[resolve('infrastructure/scripts/backup-production.sh')],{env,encoding:'utf8',timeout:60000});
 const result=run();assert.equal(result.status,0,result.stderr);
 const archive=result.stdout.trim();assert.match(archive,/\.tar$/);
 const bundle=readFileSync(archive);const recovery=join(root,'recovery');mkdirSync(recovery,{mode:0o700});
 const restored=spawnSync('docker',['run','--rm','-i','--network','none','--read-only','--cap-drop=ALL',
  '--user',`${process.getuid()}:${process.getgid()}`,
  '--mount',`type=bind,source=${recovery},target=/restore`,image,'restore','/restore/new'],{input:bundle,encoding:'utf8',timeout:60000});
 assert.equal(restored.status,0,restored.stderr);
 const destination=join(recovery,'new');const manifest=JSON.parse(readFileSync(join(destination,'manifest.json')));
 assert.equal(manifest.migration,latestVersion);assert.equal(manifest.files.length,1);
 assert.deepEqual(readFileSync(join(destination,'uploads/card.png')),png);
 assert.deepEqual(readdirSync(join(destination,'uploads')),['card.png']);
 const dump=join(destination,'database.dump');
 writeFileSync(`${dump}.sha256`,`${createHash('sha256').update(readFileSync(dump)).digest('hex')}  ${dump}\n`,{mode:0o600});
 const verification=await verifyBackup(dump,expected,{files:manifest.files});assert.equal(verification.sourceCompared,true);
 const full=await verifyFullBackup(archive,image);assert.equal(full.status,'passed');assert.equal(full.uploadedFiles,1);
 await assert.rejects(verifyBackup(dump,expected,{files:[]}),/inventory differs/);
 // An upload/delete holding the same lock must prevent a false successful backup.
 const holder=spawn('docker',['exec','-i',pg,'psql','-X','-q','-U','test','-d','test'],{stdio:['pipe','pipe','pipe']});
 holder.stdin.end("SELECT pg_advisory_lock(73119020,1); SELECT pg_sleep(30);");
 cleanups.push(()=>{try{sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid<>pg_backend_pid()");}catch{}});
 let locked=false;
 for(let i=0;i<30;i++) {
  if(sql("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=73119020 AND objid=1 AND granted").trim()==='1'){locked=true;break;}
  await new Promise(r=>setTimeout(r,100));
 }
 assert(locked);assert.notEqual(run().status,0);
 sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid<>pg_backend_pid()");
 // Missing active files fail the entire backup, retaining the last good archive.
 docker(['run','--rm','--network','none','--mount',`type=volume,source=${volume},target=/uploads`,'--entrypoint','sh',image,'-c','rm /uploads/card.png']);
 assert.notEqual(run().status,0);
 assert.deepEqual(readdirSync(env.BACKUP_DIR).sort(),[archive.split('/').at(-1),archive.split('/').at(-1)+'.sha256'].sort());
 writeUpload();
 sql('UPDATE schema_migrations SET dirty=true');
 assert.notEqual(run().status,0,'dirty migration must refuse backup');
 sql(`DROP TABLE schema_migrations;
 CREATE TABLE schema_migrations(version varchar(32) PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now());
 INSERT INTO schema_migrations(version) VALUES${versions.map(version=>`('${version}')`).join(',')};`);
 const legacy=run();assert.equal(legacy.status,0,legacy.stderr);
 const legacyCheck=await verifyFullBackup(legacy.stdout.trim(),image);
 assert.equal(legacyCheck.status,'passed');assert.equal(legacyCheck.uploadedFiles,1);
});
