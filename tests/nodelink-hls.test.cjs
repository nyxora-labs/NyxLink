const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {BackendDetector}=require('../dist');
const {createPlayer}=require('./helpers/player.cjs');
const box=(type,body=Buffer.from([0,255,128,7]))=>{const header=Buffer.alloc(8);header.writeUInt32BE(8+body.length);header.write(type,4,'ascii');return Buffer.concat([header,body]);};
const init=Buffer.concat([box('ftyp'),box('moov')]);
const fragment=Buffer.concat([box('styp'),box('moof'),box('mdat')]);
const manifest=id=>'#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MAP:URI="init.mp4?sessionId='+id+'"\n#EXTINF:4.000,\nsegment.m4s?sessionId='+id+'&segment=0\n#EXT-X-ENDLIST\n';
async function setup(t,handler){
 const {node}=createPlayer(t),calls=[];
 const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://localhost');calls.push({url,auth:req.headers.authorization,method:req.method});handler(url,res,req);});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 node.port=server.address().port;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 return {node,calls};
}
test('HLS native manifest and binary fragments use isolated session and exact routes',async t=>{
 const {node,calls}=await setup(t,(url,res)=>{
  const id=url.searchParams.get('sessionId');
  if(url.pathname.endsWith('playlist.m3u8')){res.writeHead(200,{'content-type':'application/vnd.apple.mpegurl; charset=utf-8'});res.end(manifest(id));}
  else {const isInit=url.pathname.endsWith('init.mp4');res.writeHead(200,{'content-type':isInit?'video/mp4':'video/iso.segment'});res.end(isInit?init:fragment);}
 });
 const first=await node.rest.createHlsSession('fixture+/=',{volume:90,segmentDuration:4});
 assert.match(first.sessionId,/^[a-z0-9-]+$/);assert.equal(first.playlist,manifest(first.sessionId));
 assert.notEqual((await node.rest.createHlsSession('fixture+/=')).sessionId,first.sessionId);
 assert.deepEqual(await node.rest.getHlsPlaylist(first.sessionId),first);
 assert.deepEqual(await node.rest.getHlsInitSegment(first.sessionId),init);
 assert.equal(first.complete,true);assert.equal(first.segmentCount,1);assert.equal(first.durationMs,4000);
 assert.deepEqual(await node.rest.getHlsSegment(first.sessionId,0),fragment);
 assert.equal(calls[0].url.searchParams.get('encodedTrack'),'fixture+/=');
 assert.ok(calls.every(x=>x.auth==='test-only'));
 assert.equal(node.backend.featureStatus('hls'),'available');
});
test('HLS rejects forged URIs, invalid parameters and non-native backends',async t=>{
 const {node,calls}=await setup(t,(url,res)=>{res.writeHead(200,{'content-type':'application/vnd.apple.mpegurl'});res.end(manifest(url.searchParams.get('sessionId')).replace('segment.m4s?','https://other.invalid/segment.m4s?'));});
 await assert.rejects(node.rest.createHlsSession('fixture'),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.equal(node.backend.featureStatus('hls'),'unknown');
 await assert.rejects(node.rest.getHlsPlaylist('../bad'),TypeError);
 assert.throws(()=>node.rest.getHlsSegment('valid',-1),TypeError);
 node.backend=BackendDetector.detect({version:{semver:'4.2.2'}});node.isNodeLink=false;
 await assert.rejects(node.rest.createHlsSession('fixture'),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(calls.length,1);
});

test('manifest metadata distinguishes open/unknown-duration playlists from complete VOD',async t=>{
 const {node}=await setup(t,(url,res)=>{
  const id=url.searchParams.get('sessionId');
  res.writeHead(200,{'content-type':'application/vnd.apple.mpegurl'});
  res.end('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init.mp4?sessionId='+id+'&_v=123"\n');
 });
 const reply=await node.rest.createHlsSession('fixture');
 assert.equal(reply.complete,false);assert.equal(reply.segmentCount,0);assert.equal(reply.durationMs,undefined);
});

test('malformed manifest durations, sequence numbers, dangling entries and version mismatches are rejected',async t=>{
 const {validateHlsManifest}=require('../dist/src/backends/NodeLinkHlsContracts');
 const id='fixture';
 const valid=manifest(id);
 for(const value of [
  valid.replace('#EXTINF:4.000,\n',''),
  valid.replace('segment=0','segment=1'),
  valid.replace('#EXTINF:4.000,','#EXTINF:0.000,'),
  valid.replace('#EXTINF:4.000,','#EXTINF:16.000,'),
  valid.replace('init.mp4?sessionId='+id,'init.mp4?sessionId='+id+'&_v=1'),
  valid.replace('segment=0','segment=0&_v=1&_v=2'),
  valid.replace('segment=0','segment=0#fragment'),
  valid+'#EXTINF:4.000,\n',
 ])assert.throws(()=>validateHlsManifest(value,id),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.equal(validateHlsManifest(valid,id).durationMs,4000);
});

test('HLS media MIME alone cannot certify fMP4 framing, and expired sessions do not disable the feature',async t=>{
 let mode='bad';
 const {node}=await setup(t,(url,res)=>{
  const id=url.searchParams.get('sessionId');
  if(url.pathname.endsWith('playlist.m3u8')){res.writeHead(200,{'content-type':'application/vnd.apple.mpegurl'});res.end(manifest(id));return;}
  if(mode==='expired'){res.writeHead(404,{'content-type':'application/json'});res.end(JSON.stringify({message:'Session not found or expired.'}));return;}
  const isInit=url.pathname.endsWith('init.mp4');
  res.writeHead(200,{'content-type':isInit?'video/mp4':'video/iso.segment'});
  res.end(mode==='truncated'?fragment.subarray(0,fragment.length-1):mode==='ok'?(isInit?init:fragment):Buffer.from('not-mp4'));
 });
 const session=await node.rest.createHlsSession('fixture');
 await assert.rejects(node.rest.getHlsInitSegment(session.sessionId),{code:'INVALID_PROTOCOL_RESPONSE'});
 mode='truncated';
 await assert.rejects(node.rest.getHlsSegment(session.sessionId,0),{code:'INVALID_PROTOCOL_RESPONSE'});
 mode='expired';
 await assert.rejects(node.rest.getHlsSegment(session.sessionId,0),{statusCode:404});
 assert.equal(node.backend.featureStatus('hls'),'available');
 mode='ok';
 assert.deepEqual(await node.rest.getHlsSegment(session.sessionId,0),fragment);
});

test('HLS HEAD validates selected metadata and requires explicit segment preparation',()=>{
 const {hlsHeadQuery,readHlsResourceInfo}=require('../dist/src/backends/NodeLinkHlsContracts');
 assert.equal(hlsHeadQuery('fixture',{kind:'playlist'}).query.toString(),'sessionId=fixture');
 assert.equal(hlsHeadQuery('fixture',{kind:'init'}).operation,'hls:init:head');
 const segment=hlsHeadQuery('fixture',{kind:'segment',index:0,allowPreparation:true});
 assert.equal(segment.query.toString(),'sessionId=fixture&segment=0');
 for(const bad of [{kind:'segment',index:0},{kind:'segment',index:0,allowPreparation:false},{kind:'segment',index:-1,allowPreparation:true},{kind:'segment',index:0.5,allowPreparation:true},{kind:'segment',allowPreparation:true},{kind:'playlist',encodedTrack:'fixture'},{kind:'init',index:0}]) assert.throws(()=>hlsHeadQuery('fixture',bad),TypeError);
 assert.throws(()=>hlsHeadQuery('../bad',{kind:'playlist'}),TypeError);
 const header={'content-type':'video/iso.segment','content-length':'36','set-cookie':'secret'};
 assert.deepEqual(readHlsResourceInfo(header,200,'segment',0),{kind:'segment',contentType:'video/iso.segment',contentLength:36,statusCode:200,segmentIndex:0});
 for(const bad of [{...header,'content-type':'text/html'},{...header,'content-length':'0'},{...header,'content-length':'9007199254740992'},{...header,'content-length':'16777217'},{...header,'content-range':'bytes 0-35/36'},{...header,'content-encoding':'gzip'}]) assert.throws(()=>readHlsResourceInfo(bad,200,'segment',0),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.throws(()=>readHlsResourceInfo(header,206,'segment',0),{code:'INVALID_PROTOCOL_RESPONSE'});
});
test('HLS HEAD never creates a session, consumes no body and preserves independent feature status',async t=>{
 let status=200;
 const {node,calls}=await setup(t,(url,res,req)=>{
   const expected=url.pathname.endsWith('/playlist.m3u8')?'application/vnd.apple.mpegurl; charset=utf-8':url.pathname.endsWith('/init.mp4')?'video/mp4':'video/iso.segment';
   if(status===302){res.writeHead(302,{location:'/unexpected'});res.end();return;}
   res.writeHead(status,{'content-type':expected,'content-length':'36',...(status===429?{'retry-after':'2'}:{})});res.end();
 });
 const rest=node.rest,id='existing-session';
 const playlist=await rest.getHlsResourceInfo(id,{kind:'playlist'});
 assert.deepEqual(playlist,{kind:'playlist',contentType:'application/vnd.apple.mpegurl',contentLength:36,statusCode:200});
 assert.equal((await rest.getHlsResourceInfo(id,{kind:'init'})).contentType,'video/mp4');
 assert.equal((await rest.getHlsResourceInfo(id,{kind:'segment',index:0,allowPreparation:true})).segmentIndex,0);
 assert.deepEqual(calls.map(c=>[c.method,c.url.pathname,c.url.searchParams.toString()]),[
   ['HEAD','/v4/hls/playlist.m3u8','sessionId=existing-session'],
   ['HEAD','/v4/hls/init.mp4','sessionId=existing-session'],
   ['HEAD','/v4/hls/segment.m4s','sessionId=existing-session&segment=0'],
 ]);
 assert.equal(node.backend.featureStatus('hls:head'),'available');assert.equal(node.backend.featureStatus('hls'),'unknown');
 await assert.rejects(rest.getHlsResourceInfo(id,{kind:'segment',index:0}),TypeError);
 status=404;await assert.rejects(rest.getHlsResourceInfo(id,{kind:'init'}),{statusCode:404});
 assert.equal(node.backend.featureStatus('hls:head'),'available');
 status=302;await assert.rejects(rest.getHlsResourceInfo(id,{kind:'playlist'}),{statusCode:302});
 status=429;await assert.rejects(rest.getHlsResourceInfo(id,{kind:'init'}),e=>e.statusCode===429&&e.retryAfterMs===2000&&e.body===undefined);
 assert.equal(calls.length,6);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 await assert.rejects(rest.getHlsResourceInfo(id,{kind:'playlist'}),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(calls.length,6);
});
test('HLS HEAD abort and backend replacement fence late replies',async t=>{
 let release,arrived;
 const entered=new Promise(resolve=>{arrived=resolve;});
 const {node,calls}=await setup(t,(_url,res)=>{release=()=>{res.writeHead(200,{'content-type':'video/mp4','content-length':'36'});res.end();};arrived();});
 const pending=node.rest.getHlsResourceInfo('existing',{kind:'init'});await entered;
 const old=node.backend;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});release();
 await assert.rejects(pending,/context changed/);
 assert.equal(old.featureStatus('hls:head'),'unknown');assert.equal(node.backend.featureStatus('hls:head'),'unknown');
 const controller=new AbortController();controller.abort();
 await assert.rejects(node.rest.getHlsResourceInfo('existing',{kind:'init'},{signal:controller.signal}),{name:'AbortError'});
 assert.equal(calls.length,1);
});

test('HLS creation HEAD is opt-in, isolated and returns the new session for all resources',async t=>{
 const {node,calls}=await setup(t,(url,res)=>{
   const kind=url.pathname.endsWith('playlist.m3u8')?'playlist':url.pathname.endsWith('init.mp4')?'init':'segment';
   const mime=kind==='playlist'?'application/vnd.apple.mpegurl':kind==='init'?'video/mp4':'video/iso.segment';
   res.writeHead(200,{'content-type':mime,'content-length':'36'});res.end();
 });
 const rest=node.rest;
 const options={allowSessionCreation:true,volume:90,segmentDuration:1,filters:{volume:0.8}};
 const results=[];
 for(const resource of [{kind:'playlist'},{kind:'init'},{kind:'segment',index:0,allowPreparation:true}]){
   const info=await rest.createHlsSessionResourceInfo('fixture+/=',resource,options);
   assert.equal(info.kind,resource.kind);assert.match(info.sessionId,/^[a-f0-9-]{36}$/);
   assert.equal(info.contentLength,36);assert.equal(info.segmentIndex,resource.index);
   results.push(info);
 }
 assert.equal(new Set(results.map(r=>r.sessionId)).size,3);
 for(const [i,r] of results.entries()){
   const request=calls[i];
   assert.equal(request.method,'HEAD');assert.equal(request.auth,'test-only');
   assert.equal(request.url.searchParams.get('sessionId'),r.sessionId);
   assert.equal(request.url.searchParams.get('encodedTrack'),'fixture+/=');
   assert.equal(request.url.searchParams.get('volume'),'90');
   assert.equal(request.url.searchParams.get('segmentDuration'),'1');
   assert.deepEqual(JSON.parse(request.url.searchParams.get('filters')),{volume:0.8});
 }
 assert.deepEqual(calls.map(c=>c.url.pathname),['/v4/hls/playlist.m3u8','/v4/hls/init.mp4','/v4/hls/segment.m4s']);
 assert.equal(calls[2].url.searchParams.get('segment'),'0');
 for(const invalid of [undefined,{}, {allowSessionCreation:false},{allowSessionCreation:true,sessionId:'existing'}]){
   await assert.rejects(rest.createHlsSessionResourceInfo('fixture',{kind:'playlist'},invalid),TypeError);
 }
 await assert.rejects(rest.createHlsSessionResourceInfo('fixture',{kind:'segment',index:0},options),TypeError);
 const c=new AbortController();c.abort();
 await assert.rejects(rest.createHlsSessionResourceInfo('fixture',{kind:'init'},{...options,signal:c.signal}),{name:'AbortError'});
 assert.equal(calls.length,3);
 await rest.getHlsResourceInfo(results[0].sessionId,{kind:'playlist'});
 assert.equal(calls[3].url.searchParams.has('encodedTrack'),false);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 await assert.rejects(rest.createHlsSessionResourceInfo('fixture',{kind:'playlist'},options),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(calls.length,4);
});
