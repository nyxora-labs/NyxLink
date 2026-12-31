const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{once}=require('node:events');
const {BackendDetector}=require('../dist'),{createPlayer}=require('./helpers/player.cjs');
const {profilerStreamQuery,readProfilerStreamSample,collectProfilerStream}=require('../dist/src/backends/NodeLinkProfilerStream');
const memory={rss:100,heapTotal:80,heapUsed:40,external:10};
const sample={timestamp:1001,snapshot:{action:'status',scope:'master',timestamp:1000,master:{success:true,pid:9,memory,inspectorUrl:'secret'}},
 warnings:[{level:'warn',type:'heap_pressure',pid:9,kind:'master',message:'private phrase'}],allocTop:null};
const event=value=>'event: snapshot\r\ndata: '+JSON.stringify(value)+'\r\n\r\n';
const options={code:'fixture-code',scope:'master',allowLoopbackHttp:true,allowStreaming:true,intervalMs:700,sampleCount:2};
const signal=new AbortController().signal;
test('SSE query requires explicit permission and disables allocation profiling',()=>{
 const q=profilerStreamQuery('http://127.0.0.1:2333',options);
 assert.equal(q.sampleCount,2);assert.equal(q.query.toString(),'action=status&scope=master&stream=true&intervalMs=700&allocEveryMs=0');
 for(const bad of [{...options,allowStreaming:false},{...options,sampleCount:1},{...options,sampleCount:11},{...options,intervalMs:699},{...options,timeoutMs:700},{...options,allocEveryMs:10000}])
  assert.throws(()=>profilerStreamQuery('http://127.0.0.1:2333',bad));
 assert.throws(()=>profilerStreamQuery('http://example.invalid',options),/HTTPS/);
});
test('SSE projection strips messages, paths and unwanted allocation reports',()=>{
 assert.deepEqual(readProfilerStreamSample(sample,'master'),{timestamp:1001,snapshot:{action:'status',scope:'master',timestamp:1000,master:{success:true,pid:9,memory}},
 warnings:[{level:'warn',type:'heap_pressure',pid:9,kind:'master'}]});
 assert.throws(()=>readProfilerStreamSample({...sample,allocTop:{private:'artifact'}},'master'),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.throws(()=>readProfilerStreamSample({...sample,warnings:[{...sample.warnings[0],type:'unknown'}]},'master'),{code:'INVALID_PROTOCOL_RESPONSE'});
});
test('SSE bounded collector parses fragmented CRLF and rejects incomplete or error frames',async()=>{
 const data=Buffer.from(': connected\n\n'+event(sample)+event({...sample,timestamp:1002,ignored:'é'}));
 async function* fragments(){for(let i=0;i<data.length;i+=7)yield data.subarray(i,i+7);}
 const result=await collectProfilerStream(fragments(),'master',2,signal,()=>true);
 assert.deepEqual(result.map(s=>s.timestamp),[1001,1002]);
 async function* one(value){yield Buffer.from(value);}
 for(const value of [event(sample),'event: error\ndata: {"message":"secret"}\n\n','event: snapshot\ndata: bad\n\n','x'.repeat(1024*1024+1)]){
   await assert.rejects(collectProfilerStream(one(value),'master',2,signal,()=>true),{code:'INVALID_PROTOCOL_RESPONSE'});
 }
 await assert.rejects(collectProfilerStream(fragments(),'master',2,signal,()=>false),/context changed/);
});
test('SSE transport completes requested samples and closes the connection',async t=>{
 const {node}=createPlayer(t),calls=[];let close,mode='ok';
 const closed=new Promise(resolve=>{close=resolve;});
 const server=http.createServer((req,res)=>{
   calls.push({method:req.method,url:req.url,code:req.headers['x-nodelink-code'],accept:req.headers.accept});
   if(mode==='redirect'){res.writeHead(302,{location:'/unexpected'});res.end();return;}
   res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'});res.on('close',close);
   res.write(': connected\n\n'+event(sample)+event({...sample,timestamp:1002}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');node.port=server.address().port;node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const result=await node.rest.collectNodeLinkProfilerSnapshots(options);
 assert.equal(result.length,2);await closed;
 assert.deepEqual(calls,[{method:'GET',url:'/v4/profiler?action=status&scope=master&stream=true&intervalMs=700&allocEveryMs=0',code:'fixture-code',accept:'text/event-stream'}]);
 mode='redirect';await assert.rejects(node.rest.collectNodeLinkProfilerSnapshots(options),{statusCode:302});
 const c=new AbortController();c.abort();await assert.rejects(node.rest.collectNodeLinkProfilerSnapshots({...options,signal:c.signal}),{name:'AbortError'});
 node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});node.isNodeLink=false;
 await assert.rejects(node.rest.collectNodeLinkProfilerSnapshots(options),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(calls.length,2);
});

test('SSE cancellation after opening destroys the stream without recording availability',async t=>{
 const {node}=createPlayer(t);let arrived,close;
 const entered=new Promise(resolve=>{arrived=resolve;}),closed=new Promise(resolve=>{close=resolve;});
 const server=http.createServer((_req,res)=>{
   res.on('close',close);res.writeHead(200,{'content-type':'text/event-stream'});
   res.write(': connected\n\n'+event(sample));arrived();
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');node.port=server.address().port;node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const controller=new AbortController();
 const pending=node.rest.collectNodeLinkProfilerSnapshots({...options,signal:controller.signal});
 await entered;controller.abort();
 await assert.rejects(pending,{name:'AbortError'});await closed;
 assert.equal(node.backend.featureStatus('profiler:status'),'unknown');
});
