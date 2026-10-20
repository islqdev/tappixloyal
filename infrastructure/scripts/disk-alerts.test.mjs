import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,chmodSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';

test('disk rules detect low bytes, inodes and missing/stale monitoring and recover',t=>{
  const dir=mkdtempSync(join(tmpdir(),'tappix-disk-rules-'));chmodSync(dir,0o755);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const labels={job:'tappix-backups',instance:'exporter',target:'data'};
  const descriptions={
    TappixDiskSpaceLow:'Tappix filesystem has less than 10 percent free space',
    TappixDiskSpaceCritical:'Tappix filesystem has less than 5 percent free space',
    TappixDiskInodesCritical:'Tappix filesystem has less than 5 percent free inodes',
    TappixDiskMonitoringMissing:'Tappix disk statistics are missing or stale'
  };
  const check=(alertname,time,firing,extra=labels)=>({alertname,eval_time:time,exp_alerts:firing?[{
    exp_labels:{...extra,severity:alertname==='TappixDiskSpaceLow'?'warning':'critical'},
    exp_annotations:{summary:descriptions[alertname],runbook_url:'docs/runbooks/disk-monitoring.md'}
  }]:[]});
  const series=(name,values,target=true)=>({series:`${name}{job="tappix-backups",instance="exporter"${target?',target="data"':''}}`,values});
  const tests=[
    {name:'low bytes and recovery',interval:'1m',input_series:[
      series('tappix_disk_size_bytes','100+0x12'),series('tappix_disk_available_bytes','4+0x6 50+0x5')
    ],alert_rule_test:[check('TappixDiskSpaceLow','4m',false),check('TappixDiskSpaceLow','5m',true),
      check('TappixDiskSpaceCritical','2m',true),check('TappixDiskSpaceCritical','8m',false),check('TappixDiskSpaceLow','8m',false)]},
    {name:'inode shortage',interval:'1m',input_series:[series('tappix_disk_inodes','100+0x5'),series('tappix_disk_inodes_free','4+0x5')],
      alert_rule_test:[check('TappixDiskInodesCritical','2m',true)]},
    {name:'inode statistics unsupported',interval:'1m',input_series:[series('tappix_disk_inodes','0+0x5'),series('tappix_disk_inodes_free','0+0x5')],
      alert_rule_test:[check('TappixDiskInodesCritical','3m',false)]},
    {name:'missing sampler',interval:'1m',input_series:[],alert_rule_test:[check('TappixDiskMonitoringMissing','2m',true,{job:'tappix-backups'})]},
    {name:'stale then recovered sampler',interval:'1m',input_series:[series('tappix_disk_last_success_timestamp_seconds','1+0x14 900+60x5',false)],
      alert_rule_test:[check('TappixDiskMonitoringMissing','10m',false),check('TappixDiskMonitoringMissing','13m',true,{job:'tappix-backups',instance:'exporter'}),check('TappixDiskMonitoringMissing','16m',false)]}
  ];
  writeFileSync(join(dir,'tests.json'),JSON.stringify({rule_files:['/rules/disk-alerts.yml'],evaluation_interval:'1m',tests}));
  const output=execFileSync('docker',['run','--rm','--network','none','--entrypoint','/bin/promtool',
    '-v',`${resolve('infrastructure/monitoring/disk-alerts.yml')}:/rules/disk-alerts.yml:ro`,
    '-v',`${dir}:/tests:ro`,'prom/prometheus:v3.5.0','test','rules','/tests/tests.json'],{encoding:'utf8',timeout:120000});
  assert.match(output,/SUCCESS/);
});
