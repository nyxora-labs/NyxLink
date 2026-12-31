const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {BackendDetector}=require('../dist');
const {createPlayer}=require('./helpers/player.cjs');
const {decodedStreamQuery,readDecodedStreamInfo}=require('../dist/src/backends/NodeLinkDecodedStream');
const wav={'content-type':'audio/wav','accept-ranges':'bytes','content-length':'44','content-range':'bytes 0-43/192044'};
test('decoded HEAD validates range metadata and never returns arbitrary headers',()=>{
 assert.deepEqual(readDecodedStreamInfo({...wav,authorization:'secret'},206,'wav','bytes=0-43'),{format:'wav',statusCode:206,acceptRanges:'bytes',contentLength:44,contentRange:{start:0,end:43,total:192044}});
 assert.deepEqual(readDecodedStreamInfo({'content-type':'audio/l16;rate=48000;channels=2','accept-ranges':'none'},200,'raw','bytes=0-1'),{format:'raw',statusCode:200,acceptRanges:'none'});
 for(const bad of [{...wav,'content-length':'43'},{...wav,'content-range':'bytes 1-44/192044'},{...wav,'content-type':'application/json'},{...wav,'content-encoding':'gzip'}]) assert.throws(()=>readDecodedStreamInfo(bad,206,'wav','bytes=0-43'));
 assert.throws(()=>readDecodedStreamInfo(wav,206,'wav'));
 assert.throws(()=>readDecodedStreamInfo(wav,200,'wav','bytes=0-43'));
 assert.deepEqual(readDecodedStreamInfo({...wav,'content-range':'bytes 192000-192043/192044'},206,'wav','bytes=-44').contentRange,{start:192000,end:192043,total:192044});
});
test('decoded HEAD only sends bounded encoded query, never filters, passthrough or credentials',()=>{
 const {query,format}=decodedStreamQuery('test+/=',{format:'pcm',position:500});
 assert.equal(format,'raw');assert.equal(query.get('encodedTrack'),'test+/=');assert.equal(query.get('format'),'raw');assert.equal(query.get('position'),'500');
 for(const invalid of [{format:'passthrough'},{filters:{}},{range:'bytes=0-1,4-5'},{position:-1},{timeoutMs:0},{timeoutMs:30001}]) assert.throws(()=>decodedStreamQuery('test',invalid));
 assert.throws(()=>decodedStreamQuery('x'.repeat(8001),{}));
});
test('HEAD uses isolated NodeLink capability, one bounded request and no redirect',async t=>{
 const {node}=createPlayer(t),calls=[];let status=206,held=false;
 const server=http.createServer((req,res)=>{
   calls.push({method:req.method,url:req.url,range:req.headers.range});
   if(held)return;
   if(status===302){res.writeHead(302,{location:'/unexpected'});res.end();return;}
   res.writeHead(status,wav);res.end();
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
 node.port=server.address().port;node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 const result=await node.rest.getNodeLinkDecodedStreamInfo('fixture+/=',{format:'wav',range:'bytes=0-43'});
 assert.equal(result.contentLength,44);assert.equal(calls.length,1);assert.equal(calls[0].method,'HEAD');assert.equal(calls[0].range,'bytes=0-43');
 const url=new URL(calls[0].url,'http://localhost');assert.equal(url.pathname,'/v4/loadstream');assert.equal(url.searchParams.get('encodedTrack'),'fixture+/=');
 assert.equal(node.backend.featureStatus('loadstream:head'),'available');
 status=302;await assert.rejects(node.rest.getNodeLinkDecodedStreamInfo('fixture',{format:'wav'}),e=>e.statusCode===302);assert.equal(calls.length,2);
 held=true;const controller=new AbortController();const pending=node.rest.getNodeLinkDecodedStreamInfo('fixture',{signal:controller.signal});controller.abort();await assert.rejects(pending);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 await assert.rejects(node.rest.getNodeLinkDecodedStreamInfo('fixture'),e=>e.code==='FEATURE_UNAVAILABLE');
});
