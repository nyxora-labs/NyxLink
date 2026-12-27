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
 const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://localhost');calls.push({url,auth:req.headers.authorization});handler(url,res);});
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
