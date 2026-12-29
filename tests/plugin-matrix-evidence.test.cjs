const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {cases,inspectPluginMatrix,readReports}=require('../scripts/check-plugin-matrix-evidence.cjs');
const {serverPin,matrixProfile}=require('./helpers/lavalink-plugin-lab.cjs');
const revision='a'.repeat(40);
const trackers={'xm-mod-http':'modHttp','xm-mod-local':'modLocal','xm-native':'xmHttp'};

function reports(server='release'){
 return Object.fromEntries(cases.map(profile=>{
  const tracker=trackers[profile], selected=matrixProfile(tracker?'xm':profile,server), pin=serverPin(server);
  const expectedPlugins=selected.plugins.map(p=>({name:p.advertised??p.name,version:p.version,sha256:p.sha256}));
  const plugins=expectedPlugins.map(({name,version})=>({name,version}));
  const jars=selected.plugins.map(p=>({file:p.name+'-'+p.version+'.jar',sha256:p.sha256}));
  const checks=['advertised exact plugin version','typed info inventory','local generated WAV load'];
  if(tracker)checks.push('generated tracker fixture recognized through native REST and SDK: '+tracker);
  if(profile==='lavadspx')checks.push('LavaDSPX high-pass control acknowledged (not measured audio)');
  if(profile==='java-lyrics'||profile==='lyrics-kt')checks.push('standalone lyrics current-track no-track response');
  return [profile,{sourceRevision:revision,profile,serverProfile:server,expectedServer:pin,observedServer:{...pin},image:pin.image,
   expectedPlugins,plugins,plugin:plugins.at(-1),jars,checks,passed:true,providersConfigured:false,providerPlaybackVerified:false,discordVoice:false,
   ...(tracker?{trackerObservations:{[tracker+'Wire']:'TRACK',[tracker+'Sdk']:'TRACK'},trackerRuntime:{status:'running',exitCode:0,oomKilled:false}}:{})}];
 }));
}

test('all twelve isolated exact-revision release profiles are required, without implying publication or voice',()=>{
 const result=inspectPluginMatrix(revision,'release',reports());
 assert.equal(cases.length,12);assert.equal(result.passedProfiles,12);assert.equal(result.pluginMatrixEvidenceComplete,true);
 assert.equal(result.discordVoice,false);assert.equal(result.providerPlaybackVerified,false);assert.equal(result.releaseApproved,false);
 const workflow=fs.readFileSync(path.resolve(__dirname,'../.github/workflows/lavalink-plugin-matrix.yml'),'utf8');
 const listed=workflow.match(/profile: \[([^\]]+)\]/)[1].split(',').map(x=>x.trim());
 assert.deepEqual([...listed].sort(),[...cases].sort());
 assert.throws(()=>inspectPluginMatrix(revision,'unknown',reports()));
 assert.throws(()=>inspectPluginMatrix('bad','release',reports()));
});

test('historical XM failures cannot fail a complete released receipt or become a passing historical receipt',()=>{
 const baseline=reports('baseline');
 for(const name of Object.keys(trackers))baseline[name]={...baseline[name],passed:false,errorCode:'PLUGIN_XM_TRACKER_ACCEPTANCE_FAILED',trackerRuntime:{status:'exited',exitCode:139,oomKilled:false,nativeCrash:'LIBXMP'}};
 const result=inspectPluginMatrix(revision,'baseline',baseline);
 assert.equal(result.passedProfiles,9);assert.equal(result.pluginMatrixEvidenceComplete,false);
 assert.equal(inspectPluginMatrix(revision,'release',baseline).passedProfiles,0);
 assert.equal(inspectPluginMatrix(revision,'release',reports()).pluginMatrixEvidenceComplete,true);
});

test('rejects missing, stale, mismatched image, plugin, scope or incomplete protocol evidence',()=>{
 for(const mutate of [
  r=>delete r.youtube,
  r=>r.youtube.sourceRevision='b'.repeat(40),
  r=>r.youtube.serverProfile='baseline',
  r=>r.youtube.profile='lavasrc',
  r=>r.youtube.observedServer=serverPin('baseline'),
  r=>r.youtube.expectedServer=serverPin('baseline'),
  r=>r.youtube.expectedPlugins[0].sha256='0'.repeat(64),
  r=>r.youtube.jars[0].sha256='0'.repeat(64),
  r=>r.youtube.plugins=[{name:'youtube-plugin',version:'unknown'}],
  r=>r.youtube.providerPlaybackVerified=true,
  r=>r.youtube.discordVoice=true,
  r=>r.youtube.checks=[],
  r=>r.youtube.errorCode='PLUGIN_FAILED',
  r=>r.lavadspx.checks.pop(),
  r=>r['java-lyrics'].checks.pop(),
  r=>r['xm-mod-http'].trackerObservations.modHttpSdk='NOT_RUN_SERVER_EXITED',
  r=>r['xm-native'].trackerRuntime.exitCode=139,
  r=>r['xm-native'].trackerRuntime.nativeCrash='LIBXMP'
 ]){
  const data=reports();
  mutate(data);
  const result=inspectPluginMatrix(revision,'release',data);
  assert.equal(result.pluginMatrixEvidenceComplete,false);
  assert.equal(result.passedProfiles,11);
 }
 assert.equal(inspectPluginMatrix(revision,'release',null).passedProfiles,0);
});

test('reads only bounded exact per-server report files, never accepting a baseline as released',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nyxlink-plugin-matrix-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 for(const [name,item] of Object.entries(reports('baseline')))fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(item));
 assert.equal(inspectPluginMatrix(revision,'release',readReports(dir,'release')).passedProfiles,0);
 for(const [name,item] of Object.entries(reports()))fs.writeFileSync(path.join(dir,name+'-release.json'),JSON.stringify(item));
 assert.equal(inspectPluginMatrix(revision,'release',readReports(dir,'release')).passedProfiles,12);
 fs.writeFileSync(path.join(dir,'youtube-release.json'),'{malformed');
 fs.writeFileSync(path.join(dir,'lavasrc-release.json'),'x'.repeat(256*1024+1));
 fs.writeFileSync(path.join(dir,'irrelevant-release.json'),JSON.stringify(reports().youtube));
 assert.equal(inspectPluginMatrix(revision,'release',readReports(dir,'release')).passedProfiles,10);
});
