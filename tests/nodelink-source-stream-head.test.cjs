const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{once}=require('node:events');
const {BackendDetector}=require('../dist'),{createPlayer}=require('./helpers/player.cjs');
const {sourceStreamHeadQuery,readSourceStreamHeadInfo}=require('../dist/src/backends/NodeLinkSourceStreamHead');
const formatHeaders={'content-type':'application/json; charset=utf-8','content-length':'300'};
const audioHeaders={'content-type':'audio/wav','content-length':'44','accept-ranges':'bytes','content-range':'bytes 0-43/96044',
 'x-nodelink-passthrough':'true','x-nodelink-source':'http','x-nodelink-format':'wav','x-nodelink-protocol':'http','x-nodelink-seekable':'true'};
test('source HEAD requires opt-in, validates canonical modes and bounds the query',()=>{
 const opts={format:'passthrough',allowSourceResolution:true,range:'bytes=0-43',position:500,itag:140};
 const prepared=sourceStreamHeadQuery('fixture+/=',opts);
 assert.equal(prepared.query.get('encodedTrack'),'fixture+/=');
 assert.equal(prepared.query.get('position'),'500');assert.equal(prepared.query.get('itag'),'140');
 assert.equal(prepared.query.has('range'),false);assert.equal(prepared.range,'bytes=0-43');
 for(const bad of [undefined,{}, {format:'formats'}, {format:'formats',allowSourceResolution:false},
  {format:'formats',allowSourceResolution:true,range:'bytes=0-43'}, {...opts,position:-1},{...opts,itag:0},
  {...opts,range:'bytes=1-2,3-4'}, {...opts,timeoutMs:30001},{...opts,filters:{}}]) assert.throws(()=>sourceStreamHeadQuery('fixture',bad));
 assert.throws(()=>sourceStreamHeadQuery('x'.repeat(8001),opts));
});
test('source HEAD projects metadata, differentiates ignored range and validates 206 framing',()=>{
 assert.deepEqual(readSourceStreamHeadInfo({...formatHeaders,authorization:'secret'},200,'formats'),{format:'formats',statusCode:200,contentType:'application/json',contentLength:300});
 const result=readSourceStreamHeadInfo({...audioHeaders,'set-cookie':'secret'},206,'passthrough','bytes=0-43');
 assert.deepEqual(result,{format:'passthrough',statusCode:206,contentType:'audio/wav',source:'http',sourceFormat:'wav',protocol:'http',advertisedSeekable:true,acceptRanges:'bytes',rangeApplied:true,contentLength:44,contentRange:{start:0,end:43,total:96044}});
 const full={...audioHeaders,'content-length':'96044'};delete full['content-range'];
 assert.equal(readSourceStreamHeadInfo(full,200,'passthrough','bytes=0-43').rangeApplied,false);
 assert.deepEqual(readSourceStreamHeadInfo({...audioHeaders,'content-range':'bytes 0-43/*'},206,'passthrough','bytes=0-43').contentRange,{start:0,end:43});
 assert.deepEqual(readSourceStreamHeadInfo({...audioHeaders,'content-range':'bytes 96000-96043/96044'},206,'passthrough','bytes=-44').contentRange,{start:96000,end:96043,total:96044});
 for(const bad of [{...audioHeaders,'content-length':'43'},{...audioHeaders,'content-range':'bytes 1-44/96044'},{...audioHeaders,'content-type':'application/json'},{...audioHeaders,'x-nodelink-passthrough':'false'},{...audioHeaders,'x-nodelink-source':'https://host.invalid/secret'},{...audioHeaders,'content-encoding':'gzip'}])
  assert.throws(()=>readSourceStreamHeadInfo(bad,206,'passthrough','bytes=0-43'),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.throws(()=>readSourceStreamHeadInfo(audioHeaders,206,'passthrough'),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.throws(()=>readSourceStreamHeadInfo({...formatHeaders,'content-length':'0'},200,'formats'),{code:'INVALID_PROTOCOL_RESPONSE'});
});
test('source HEAD transport uses one native request per call, not POST or redirects',async t=>{
 const {node}=createPlayer(t),calls=[];let status=0;
 const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');calls.push({method:req.method,url,range:req.headers.range});
  if(status===302){res.writeHead(302,{location:'/unexpected'});res.end();return;}
  const formats=url.searchParams.get('format')==='formats';res.writeHead(formats?200:206,formats?formatHeaders:audioHeaders);res.end();
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
 node.port=server.address().port;node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 const formats=await node.rest.getNodeLinkSourceStreamInfo('fixture',{format:'formats',allowSourceResolution:true});
 assert.equal(formats.contentLength,300);
 const pass=await node.rest.getNodeLinkSourceStreamInfo('fixture+/=',{format:'passthrough',allowSourceResolution:true,range:'bytes=0-43'});
 assert.equal(pass.rangeApplied,true);
 assert.deepEqual(calls.map(c=>[c.method,c.url.pathname,c.url.searchParams.get('format'),c.range]),[['HEAD','/v4/loadstream','formats',undefined],['HEAD','/v4/loadstream','passthrough','bytes=0-43']]);
 assert.equal(calls[1].url.searchParams.get('encodedTrack'),'fixture+/=');
 assert.equal(node.backend.featureStatus('loadstream:head'),'available');
 status=302;await assert.rejects(node.rest.getNodeLinkSourceStreamInfo('fixture',{format:'formats',allowSourceResolution:true}),{statusCode:302});
 const controller=new AbortController();controller.abort();
 await assert.rejects(node.rest.getNodeLinkSourceStreamInfo('fixture',{format:'formats',allowSourceResolution:true,signal:controller.signal}),{name:'AbortError'});
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 await assert.rejects(node.rest.getNodeLinkSourceStreamInfo('fixture',{format:'formats',allowSourceResolution:true}),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(calls.length,3);
});
