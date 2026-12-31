const test = require('node:test');
const assert = require('node:assert/strict');
const { BackendDetector, Rest } = require('../dist');
const { createPlayer } = require('./helpers/player.cjs');
const http = require('node:http');
const { once } = require('node:events');

const adapter = kind => BackendDetector.detect({version:{semver:kind==='nodelink'?'3.10.0':'4.2.2'},isNodelink:kind==='nodelink'});

test('common v4 endTime and plugin fields are available with both adapters',()=>{
  for(const kind of ['lavalink','nodelink']){
    const backend=adapter(kind);
    assert.deepEqual(backend.preparePlayerUpdate({endTime:120000,customPlugin:{enabled:true}}),{endTime:120000,customPlugin:{enabled:true}});
    assert.deepEqual(backend.preparePlayerUpdate({endTime:null}),{endTime:null});
  }
});

test('explicit null and false NodeLink options are rejected on Lavalink',()=>{
  const backend=adapter('lavalink');
  for(const patch of [{nextTrack:null},{loudnessNormalizer:false},{fading:{enabled:false}},{track:{audioTrackId:''}},{ducking:false},{track:{language:null}}]){
    assert.throws(()=>backend.preparePlayerUpdate(patch),{code:'FEATURE_UNAVAILABLE'});
  }
});

test('known unavailable NodeLink features cannot be requested',()=>{
  const backend=adapter('nodelink');
  backend.recordFeature('nextTrack','unavailable');
  assert.throws(()=>backend.preparePlayerUpdate({nextTrack:null}),{code:'FEATURE_UNAVAILABLE'});
  assert.deepEqual(backend.preparePlayerUpdate({loudnessNormalizer:false,ducking:false,track:{encoded:'fixture',language:'es'}}),{loudnessNormalizer:false,ducking:false,track:{encoded:'fixture',language:'es'}});
  assert.throws(()=>backend.preparePlayerUpdate({ducking:'false'}),TypeError);
  assert.throws(()=>backend.preparePlayerUpdate({track:{language:123}}),TypeError);
  backend.recordFeature('audioTrackId','unavailable');
  assert.throws(()=>backend.preparePlayerUpdate({track:{language:'es'}}),{code:'FEATURE_UNAVAILABLE'});
});

test('voice normalization does not mutate the caller payload',()=>{
  const backend=adapter('nodelink');
  const payload={voice:{token:'test',sessionId:'session',endpoint:'example.invalid'}};
  assert.equal(backend.preparePlayerUpdate(payload,'channel').voice.channelId,'channel');
  assert.equal(payload.voice.channelId,undefined);
  assert.throws(()=>backend.preparePlayerUpdate({voice:{token:'test'}}),/voice payload requires/);
});

test('Player sends endTime to Lavalink and rejects unsupported next-track clearing',async t=>{
  const {player,node,requests}=createPlayer(t);
  node.backend=adapter('lavalink');
  await player.updatePlayer({endTime:90000});
  assert.equal(requests[0].payload.endTime,90000);
  await assert.rejects(player.updatePlayer({nextTrack:null}),{code:'FEATURE_UNAVAILABLE'});
  assert.equal(requests.length,1);
});

test('direct REST calls apply the same adapter policy before issuing HTTP',async t=>{
  const {node,player}=createPlayer(t);
  let calls=0;
  const server=http.createServer(async(req,res)=>{
    calls++;let body='';for await(const part of req) body+=part;
    res.setHeader('content-type','application/json');res.end(body);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  node.port=server.address().port;
  node.sessionId='protocol-fixture-session';
  node.backend=adapter('lavalink');
  const rest=new Rest(node);
  await assert.rejects(rest.updatePlayer(player.guildId,{nextTrack:null}),{code:'FEATURE_UNAVAILABLE'});
  assert.equal(calls,0);
  assert.deepEqual(await rest.updatePlayer(player.guildId,{endTime:null}),{endTime:null});
  assert.equal(calls,1);
});

 test('NodeLink audio selection accepts native aliases and null on current and preloaded tracks',()=>{
  const backend=adapter('nodelink');
  const patch={track:{encoded:'main',audioTrackId:null},nextTrack:{encoded:'next',audioTrackId:'es.4',language:'en.1'}};
  assert.deepEqual(backend.preparePlayerUpdate(patch),patch);
  for(const field of ['track','nextTrack']) for(const key of ['audioTrackId','language']){
    assert.throws(()=>backend.preparePlayerUpdate({[field]:{encoded:'fixture',[key]:4}}),TypeError);
  }
  backend.recordFeature('audioTrackId','unavailable');
  assert.throws(()=>backend.preparePlayerUpdate({nextTrack:{encoded:'next',audioTrackId:'es'}}),{code:'FEATURE_UNAVAILABLE'});
  assert.throws(()=>adapter('lavalink').preparePlayerUpdate(patch),{code:'FEATURE_UNAVAILABLE'});
});


test('legacy track selectors are canonicalized without mutating caller objects',()=>{
  for(const kind of ['lavalink','nodelink']){
    const backend=adapter(kind);
    const patch={encodedTrack:'fixture',startTime:10,customPlugin:{enabled:true}};
    assert.deepEqual(backend.preparePlayerUpdate(patch),{track:{encoded:'fixture'},position:10,customPlugin:{enabled:true}});
    assert.equal(patch.encodedTrack,'fixture');
    assert.equal(patch.startTime,10);
    assert.deepEqual(backend.preparePlayerUpdate({encodedTrack:null}),{track:{encoded:null}});
    assert.deepEqual(backend.preparePlayerUpdate({identifier:'fixture',startTime:10,position:20}),{track:{identifier:'fixture'},position:20});
    for(const invalid of [{encodedTrack:'a',identifier:'b'},{track:{encoded:'a'},encodedTrack:null},{track:{encoded:'a',identifier:'b'}},{track:null},{track:{userData:[]}},{track:{encoded:''}},{track:{identifier:null}},{position:-1},{position:NaN},{volume:1001},{paused:'false'},{filters:[]}]){
      assert.throws(()=>backend.preparePlayerUpdate(invalid));
    }
  }
});

test('numeric and preload semantics reflect the selected backend',()=>{
  const ll=adapter('lavalink'),nl=adapter('nodelink');
  assert.throws(()=>ll.preparePlayerUpdate({position:1.5}),RangeError);
  assert.throws(()=>ll.preparePlayerUpdate({volume:1.5}),RangeError);
  assert.throws(()=>ll.preparePlayerUpdate({endTime:0}),RangeError);
  assert.deepEqual(nl.preparePlayerUpdate({position:1.5,volume:1.5,endTime:0}),{position:1.5,volume:1.5,endTime:0});
  assert.deepEqual(nl.preparePlayerUpdate({nextTrack:{encoded:null}}),{nextTrack:null});
  assert.deepEqual(nl.preparePlayerUpdate({nextTrack:{identifier:'fixture'}}),{nextTrack:{identifier:'fixture'}});
  assert.throws(()=>nl.preparePlayerUpdate({nextTrack:{}}),TypeError);
  assert.throws(()=>nl.preparePlayerUpdate({nextTrack:{encoded:'a',identifier:'b'}}),TypeError);
  assert.throws(()=>ll.preparePlayerUpdate({nextTrack:{identifier:'fixture'}}),{code:'FEATURE_UNAVAILABLE'});
});

test('Player tracks canonicalized legacy play and rejects uncorrelated native preloads',async t=>{
  const {player,node,requests}=createPlayer(t);
  node.backend=adapter('nodelink');
  await player.updatePlayer({encodedTrack:'fixture'});
  assert.equal(requests[0].payload.track.encoded,'fixture');
  assert.equal(requests[0].payload.encodedTrack,undefined);
  await player.updatePlayer({nextTrack:{encoded:null}});
  assert.equal(requests[1].payload.nextTrack,null);
  await assert.rejects(player.updatePlayer({nextTrack:{identifier:'fixture'}}),/low-level REST/);
  assert.equal(requests.length,2);
});

test('player update is cancelled when the session changes during ownership validation',async t=>{
  const {player,node,manager,requests}=createPlayer(t);
  const {deferred}=require('./helpers/player.cjs');
  const gate=deferred(),entered=deferred();
  const old=manager.guildOwnership;
  manager.guildOwnership={assertCurrent:()=>{entered.resolve();return gate.promise;}};
  node.sessionId='old-session';
  try {
    const pending=player.updatePlayer({volume:50});
    await entered.promise;
    node.sessionId='new-session';
    gate.resolve();
    await assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
    assert.equal(requests.length,0);
  } finally { manager.guildOwnership=old; }
});

test('low-level REST accepts identifier preload and validates noReplace before transport',async t=>{
  const {node,player}=createPlayer(t);
  const bodies=[];
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const part of req) body+=part;
    bodies.push(JSON.parse(body));
    res.setHeader('content-type','application/json');res.end(body);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  node.port=server.address().port;
  node.sessionId='protocol-fixture-session';
  node.backend=adapter('nodelink');
  const rest=new Rest(node);
  await assert.rejects(rest.updatePlayer(player.guildId,{volume:20},'false'),TypeError);
  assert.equal(bodies.length,0);
  await rest.updatePlayer(player.guildId,{nextTrack:{identifier:'fixture'}});
  await rest.updatePlayer(player.guildId,{encodedTrack:null});
  assert.deepEqual(bodies,[{nextTrack:{identifier:'fixture'}},{track:{encoded:null}}]);
});


test('explicit raw Player update rejects a stale transport error with a typed cancellation',async t=>{
  const {player,node}=createPlayer(t);
  const {deferred}=require('./helpers/player.cjs');
  const entered=deferred(),gate=deferred();
  node.sessionId='old-session';
  node.rest.updatePlayer=async()=>{entered.resolve();return gate.promise;};
  const pending=player.updatePlayer({volume:50});
  await entered.promise;
  node.sessionId='new-session';
  gate.reject(new Error('Player update session changed'));
  await assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
});
