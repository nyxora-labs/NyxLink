const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {BackendDetector,Rest}=require('../dist');
const inventory=require('./fixtures/released-backend-api-inventory.json');
const pins=require('./integration/backend-servers.json');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const params={sessionId:'session',guildId:'guild',groupId:'group',mixId:'layer'};
const materialize=p=>p.replace(/:(sessionId|guildId|groupId|mixId)/g,(_,key)=>params[key]);
const key=r=>r.method+' '+r.path;

test('released inventory pins both upstream trees and classifies every recorded module and route',()=>{
  assert.equal(inventory.schemaVersion,1);
  for(const [backend,b] of Object.entries(inventory.backends)){
    const pin=pins[backend+'Release'];
    assert.equal(b.version,pin.version);
    assert.equal(b.commit,pin.commit);
    assert.equal(b.modules.length,backend==='nodelink'?32:7);
    const modules=new Set(), routes=new Map();
    for(const m of b.modules){
      assert.ok(!modules.has(m.source),m.source);
      modules.add(m.source);
      assert.match(m.blob,/^[a-f0-9]{40}$/);
      assert.ok(m.routes.length,m.source);
      for(const r of m.routes){
        assert.ok(!routes.has(key(r)),key(r));
        routes.set(key(r),r);
        assert.ok(['sdk','partial','alias','excluded'].includes(r.disposition));
        if(r.disposition!=='sdk') assert.ok(r.note,key(r));
        if(r.disposition==='sdk'||r.disposition==='partial'){
          assert.ok(r.sdk.length,key(r));
          for(const method of r.sdk) assert.equal(typeof Rest.prototype[method],'function',method);
        }else assert.equal(r.operation,undefined,key(r));
      }
    }
    for(const r of routes.values()) if(r.disposition==='alias'){
      const canonical=routes.get(r.canonicalMethod+' '+r.canonicalPath);
      assert.ok(canonical&&['sdk','partial'].includes(canonical.disposition),key(r));
    }
    assert.match(b.gateway.blob,/^[a-f0-9]{40}$/);
  }
});

test('every native extension operation is classified and resolves the pinned method and path',()=>{
  const node=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  const lava=BackendDetector.detect({version:{semver:'4.3.0'}});
  const native=inventory.backends.nodelink.modules.flatMap(m=>m.routes);
  const experimental=inventory.experimental;
  assert.ok(experimental.every(r=>!native.some(n=>n.path===r.path)));
  const rows=[...native.filter(r=>r.operation),...experimental];
  const observed=new Set();
  for(const r of rows){
    assert.ok(!observed.has(r.operation),r.operation);
    observed.add(r.operation);
    for(const method of r.sdk) assert.equal(typeof Rest.prototype[method],'function',method);
    const resolved=node.resolveExtension(r.operation,params);
    assert.equal(resolved.method,r.method,r.operation);
    assert.equal(resolved.path,materialize(r.path),r.operation);
    assert.throws(()=>lava.resolveExtension(r.operation,params),{code:'FEATURE_UNAVAILABLE'});
  }
  const definitionKeys=[...read('src/backends/ExtensionRoutes.ts').matchAll(/^\s{4}(?:'([^']+)'|([a-zA-Z][\w]*)):\s*\{\s*feature:/gm)].map(m=>m[1]||m[2]);
  assert.ok(definitionKeys.length>0);
  assert.deepEqual([...observed].sort(),definitionKeys.sort());
});

test('released gateway names remain accounted for in the dispatch surface',()=>{
  const source=read('src/entities/Node.ts')+'\n'+read('src/backends/SponsorBlockEvents.ts');
  const nl=inventory.backends.nodelink.gateway, ll=inventory.backends.lavalink.gateway;
  assert.equal(nl.declaredEvents.length,24);
  assert.equal(ll.declaredEvents.length,8);
  const names=new Set([...ll.declaredEvents,...nl.declaredEvents,...nl.additionalProtocolOperations,...nl.additionalAuditedEvents]);
  for(const name of names) assert.ok(source.includes("'"+name+"'")||source.includes('"'+name+'"'),name);
});

test('profiler POST classifies all eleven native action names and guards the supported boundary',()=>{
  const rows=inventory.backends.nodelink.profilerPostActions;
  const names=rows.map(r=>r.action).sort();
  assert.deepEqual(names,['all','allocTop','closeInspector','cpuStart','cpuStop','forceGc','heapSamplingStart','heapSamplingStop','heapSnapshot','openInspector','status'].sort());
  assert.equal(rows.filter(r=>r.disposition==='sdk').length,8);
  assert.equal(rows.filter(r=>r.disposition==='alias').length,1);
  assert.equal(rows.filter(r=>r.disposition==='excluded').length,2);
  for(const row of rows){
    if(row.disposition==='excluded') assert.ok(row.note&&!row.sdk);
    else assert.equal(typeof Rest.prototype[row.sdk],'function',row.action);
  }
});
