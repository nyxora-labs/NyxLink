const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{once}=require('node:events');
const {BackendDetector}=require('../dist'),{createPlayer}=require('./helpers/player.cjs');
const {profilerSequenceRequest,readProfilerSequenceResult}=require('../dist/src/backends/NodeLinkProfilerSequence');
const {profilerCommandBody}=require('../dist/src/backends/NodeLinkDiagnostics');
const origin='http://127.0.0.1:2333';
const base={code:'fixture-code',allowLoopbackHttp:true,scope:'master',confirm:true,allowResourceImpact:true};
const alloc={...base,action:'allocTop',allowExistingSamplingStop:true,durationMs:1000,samplingInterval:4096,name:'fixture'};
const memory={rss:100,heapTotal:80,heapUsed:40,external:10};
const step=(action,timestamp,master)=>({action,scope:'master',timestamp,master});
const snapshot=timestamp=>step('status',timestamp,{success:true,pid:9,memory,inspectorUrl:'private'});
const report={action:'allocTop',scope:'master',startedAt:1000,finishedAt:2037,durationMs:1000,steps:{
 started:step('heapSamplingStart',1000,{success:true,pid:9,alreadyActive:true}),
 stopped:step('heapSamplingStop',2000,{success:true,pid:9,outputPath:'/private/artifact',topSites:[{url:'secret'}]})}};
const all={action:'all',scope:'master',startedAt:10,finishedAt:55,steps:{before:snapshot(10),gc:step('forceGc',20,{success:false,error:'private failure'}),
 afterGc:snapshot(30),heapSnapshot:step('heapSnapshot',40,{success:true,outputPath:'/private/heap'})}};
test('sequence inputs are explicit, bounded and cannot silently select workers or bind an inspector',()=>{
 assert.deepEqual(profilerSequenceRequest(origin,alloc).body,{action:'allocTop',scope:'master',name:'fixture',durationMs:1000,samplingInterval:4096});
 assert.deepEqual(profilerSequenceRequest(origin,{...base,action:'all'}).body,{action:'all',scope:'master'});
 for(const invalid of [{...alloc,allowExistingSamplingStop:false},{...alloc,allowResourceImpact:false},{...alloc,confirm:false},
 {...alloc,scope:undefined},{...alloc,workerId:123},{...alloc,name:'../private'},{...alloc,action:'openInspector'},
 {...alloc,durationMs:999},{...alloc,durationMs:120001},{...alloc,timeoutMs:1000},{...alloc,samplingInterval:4095},
 {...base,action:'all',durationMs:1000}])assert.throws(()=>profilerSequenceRequest(origin,invalid));
 assert.throws(()=>profilerCommandBody(origin,{code:'fixture-code',allowLoopbackHttp:true,confirm:true,scope:'workers',action:'forceGc',workerId:123}),TypeError);
 assert.throws(()=>profilerCommandBody(origin,{code:'fixture-code',allowLoopbackHttp:true,confirm:true,scope:'master',action:'openInspector'}),TypeError);
});
test('sequence projection checks every stage, preserves partial failures and redacts artifacts',()=>{
 const a=readProfilerSequenceResult(report,profilerSequenceRequest(origin,alloc).body);
 assert.equal(a.finishedAt,2037);assert.equal(a.steps.started.master.alreadyActive,true);assert.equal(a.steps.stopped.master.artifactCreated,true);
 assert.ok(!JSON.stringify(a).includes('private'));assert.ok(!JSON.stringify(a).includes('secret'));
 const b=readProfilerSequenceResult(all,profilerSequenceRequest(origin,{...base,action:'all'}).body);
 assert.equal(b.finishedAt,55);assert.equal(b.steps.gc.master.success,false);assert.equal(b.steps.heapSnapshot.master.artifactCreated,true);
 assert.ok(!JSON.stringify(b).includes('private'));
 for(const invalid of [{...report,durationMs:1001},{...report,startedAt:1},{...report,finishedAt:1999},{...report,steps:{...report.steps,stopped:{...report.steps.stopped,timestamp:999}}},{...report,scope:'all'},{...report,steps:{...report.steps,stopped:{...report.steps.stopped,action:'cpuStop'}}}])
 assert.throws(()=>readProfilerSequenceResult(invalid,profilerSequenceRequest(origin,alloc).body),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.throws(()=>readProfilerSequenceResult({...all,steps:{...all.steps,afterGc:snapshot(19)}},profilerSequenceRequest(origin,{...base,action:'all'}).body),{code:'INVALID_PROTOCOL_RESPONSE'});
});
test('native POST composite actions are one request with redacted results, not SDK-orchestrated retries',async t=>{
 const {node}=createPlayer(t),calls=[];let status=200;
 const server=http.createServer(async(req,res)=>{
   let text='';for await(const c of req)text+=c;const body=JSON.parse(text);
   calls.push({method:req.method,url:req.url,code:req.headers['x-nodelink-code'],body});
   res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(status===200?(body.action==='all'?all:report):{message:'fixture-code'}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');node.port=server.address().port;node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 assert.equal((await node.rest.runNodeLinkProfilerSequence(alloc)).steps.stopped.master.artifactCreated,true);
 assert.equal((await node.rest.runNodeLinkProfilerSequence({...base,action:'all'})).steps.gc.master.success,false);
 assert.deepEqual(calls.map(c=>[c.method,c.url,c.body.action,c.code]),[['POST','/v4/profiler','allocTop','fixture-code'],['POST','/v4/profiler','all','fixture-code']]);
 assert.deepEqual(calls[0].body,{action:'allocTop',scope:'master',name:'fixture',durationMs:1000,samplingInterval:4096});
 status=403;await assert.rejects(node.rest.runNodeLinkProfilerSequence(alloc),e=>e.statusCode===403&&!JSON.stringify(e).includes('fixture-code'));
 const c=new AbortController();c.abort();await assert.rejects(node.rest.runNodeLinkProfilerSequence({...alloc,signal:c.signal}),{name:'AbortError'});
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 await assert.rejects(node.rest.runNodeLinkProfilerSequence(alloc),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(calls.length,3);
});
