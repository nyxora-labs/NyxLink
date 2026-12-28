const test=require('node:test'),assert=require('node:assert/strict');
const {readNodeLinkStreamEvent,NodeLinkAdapter,BackendDetector}=require('../dist');
const {createPlayer,createTrack}=require('./helpers/player.cjs');
const guildId='123456789012345678';
const track={encoded:'encoded-stream',info:{identifier:'stream',sourceName:'http'},userData:{privateField:'fixture'},pluginInfo:{privateField:'fixture'}};
const icy=()=>({receivedAt:12345,icy:{name:'Station',description:null,genre:'Jazz',url:null,bitrate:'128'},metadata:{raw:"StreamTitle='Fixture';",streamTitle:'Fixture',streamUrl:null,fields:{StreamTitle:'Fixture'}}});
const event=(type,body,wireTrack=track)=>({op:'event',type,guildId,track:wireTrack,...body});

test('released radio event projects native stream metadata, nulls and detached fields',()=>{
 const raw=event('StreamMetadataEvent',{stream:icy()});
 const result=readNodeLinkStreamEvent(raw);
 assert.deepEqual(result,{guildId,track:{encoded:track.encoded,identifier:'stream',sourceName:'http'},kind:'icy',stream:raw.stream});
 result.stream.metadata.fields.StreamTitle='changed';
 assert.equal(raw.stream.metadata.fields.StreamTitle,'Fixture');
 assert.equal(result.track.userData,undefined);assert.equal(result.track.pluginInfo,undefined);
});
test('EternalBox info preserves native counts, explicit nulls and links without extra provider metadata',()=>{
 const metadata={id:'fixture',service:'spotify',analysisSummary:{durationMs:180000,beats:300,bars:null,unknown:42},spotify:{id:'fixture',durationMs:180000,url:null,secret:'fixture'},links:{jukeboxPage:'https://example.invalid/box',streamUrl:null,custom:'ignored'}};
 const raw=event('EternalBoxInfoEvent',{eternalbox:metadata});const result=readNodeLinkStreamEvent(raw);
 assert.deepEqual(result.eternalbox,{id:'fixture',service:'spotify',analysisSummary:{durationMs:180000,beats:300,bars:null},spotify:{id:'fixture',url:null,durationMs:180000},links:{jukeboxPage:'https://example.invalid/box',streamUrl:null}});
 result.eternalbox.analysisSummary.beats=5;assert.equal(metadata.analysisSummary.beats,300);
});
test('jump and loop indices are preserved, never interpreted as milliseconds',()=>{
 for(const type of ['jump','loop']){
  const data={id:'ebox',fromBeat:92,toBeat:0,type};
  const result=readNodeLinkStreamEvent(event('EternalBoxJumpEvent',{eternalbox:data}));
  assert.deepEqual(result.eternalbox,data);assert.equal(result.position,undefined);
 }
 assert.equal(readNodeLinkStreamEvent(event('EternalBoxJumpEvent',{eternalbox:{id:'ebox',fromBeat:-1,toBeat:0,type:'jump'}})),undefined);
});
test('malformed or oversized metadata never produces a normalized observation',()=>{
 const raw=event('StreamMetadataEvent',{stream:icy()});
 for(const invalid of [
   {...raw,guildId:'bad'}, {...raw,track:null}, {...raw,track:{info:{identifier:'stream'}}},
   {...raw,stream:{...icy(),receivedAt:-1}}, {...raw,stream:{...icy(),metadata:{...icy().metadata,fields:{bad:8}}}},
   {...raw,stream:{...icy(),metadata:{...icy().metadata,raw:'x'.repeat(16385)}}},
   event('StreamMetadataEvent',{metadata:icy()})
 ])assert.equal(readNodeLinkStreamEvent(invalid),undefined);
 const safe=icy();safe.metadata.fields=JSON.parse('{"__proto__":"fixture"}');
 const out=readNodeLinkStreamEvent(event('StreamMetadataEvent',{stream:safe}));
 assert.equal(Object.hasOwn(out.stream.metadata.fields,'__proto__'),true);
 assert.equal(Object.getPrototypeOf(out.stream.metadata.fields),Object.prototype);
});

test('stream dispatch preserves legacy events and only normalizes current NodeLink playback',t=>{
 const {node,player,manager}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());
 player.current=createTrack('stream');const legacy=[],typed=[];
 manager.on('streamMetadata',(_p,payload)=>{legacy.push(payload);payload.stream.metadata.streamTitle='legacy-mutated';});
 manager.on('nodeLinkStreamEvent',(_p,payload)=>typed.push(payload));
 const raw=event('StreamMetadataEvent',{stream:icy()});
 node.handleEvent(player,raw);
 assert.equal(legacy[0],raw);assert.equal(typed[0].stream.metadata.streamTitle,'Fixture');
 node.handleEvent(player,event('StreamMetadataEvent',{stream:icy()},{...track,encoded:'wrong'}));
 assert.equal(typed.length,1);assert.equal(legacy.length,2);
 node.backend=BackendDetector.detect({version:{semver:'4.3.0'},isNodelink:false});node.isNodeLink=false;
 node.handleEvent(player,event('StreamMetadataEvent',{stream:icy()}));
 assert.equal(typed.length,1);assert.equal(legacy.length,3);
});
test('same-encoding replacement and synchronous session change reject stale stream observations',async t=>{
 const {node,player,manager,requests}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());
 assert.equal(await player.play({track:createTrack('stream')}),true);
 const old=requests.findLast(x=>x.payload.track?.encoded==='encoded-stream').payload.track;
 assert.equal(await player.play({track:createTrack('stream')}),true);
 const current=requests.findLast(x=>x.payload.track?.encoded==='encoded-stream').payload.track;
 const typed=[];manager.on('nodeLinkStreamEvent',(_p,payload)=>typed.push(payload));
 node.handleEvent(player,event('StreamMetadataEvent',{stream:icy()},old));
 assert.equal(typed.length,0);
 node.handleEvent(player,event('StreamMetadataEvent',{stream:icy()},current));
 assert.equal(typed.length,1);
 manager.on('streamMetadata',()=>{node.sessionId='rotated';});
 node.handleEvent(player,event('StreamMetadataEvent',{stream:icy()},current));
 assert.equal(typed.length,1);
});
