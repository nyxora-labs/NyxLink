const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {BackendDetector}=require('../dist');
const {createPlayer}=require('./helpers/player.cjs');
const {prepareSessionPatch,validateLoadStreamRange,normalizeBackendStats}=require('../dist/src/backends/ReleasedApiContracts');

test('Lavalink 4.3 session timeout is positive when transmitted, NodeLink retains zero and fractional values',()=>{
  assert.deepEqual(prepareSessionPatch('lavalink','4.3.0',false,0),{resuming:false});
  assert.throws(()=>prepareSessionPatch('lavalink','4.3.0',true,0),RangeError);
  assert.deepEqual(prepareSessionPatch('lavalink','4.3.0',true,0.5),{resuming:true,timeout:1});
  assert.deepEqual(prepareSessionPatch('lavalink','4.3.1',true,60.25),{resuming:true,timeout:61});
  assert.deepEqual(prepareSessionPatch('lavalink','4.2.2',false,0),{resuming:false,timeout:0});
  assert.deepEqual(prepareSessionPatch('nodelink','3.10.0',true,0),{resuming:true,timeout:0});
  assert.deepEqual(prepareSessionPatch('nodelink','3.10.0',true,0.5),{resuming:true,timeout:0.5});
  for(const timeout of [-1,Infinity,NaN]) assert.throws(()=>prepareSessionPatch('nodelink','3.10.0',true,timeout),TypeError);
  assert.throws(()=>prepareSessionPatch('lavalink','4.3.0','false',60),TypeError);
});

test('session REST sends backend-specific wire body and preserves actual acknowledgement',async t=>{
  const {node}=createPlayer(t);
  node.sessionId='test-session';
  let timeout=60;
  const calls=[];
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    const patch=JSON.parse(body);calls.push({method:req.method,url:req.url,patch});
    if(patch.timeout!==undefined)timeout=patch.timeout;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({resuming:patch.resuming,timeout}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
  node.port=server.address().port;
  node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
  assert.deepEqual(await node.rest.updateSession(false,0),{resuming:false,timeout:60});
  await assert.rejects(node.rest.updateSession(true,0),RangeError);
  assert.deepEqual(await node.rest.updateSession(true,0.5),{resuming:true,timeout:1});
  node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  assert.deepEqual(await node.rest.updateSession(false,0),{resuming:false,timeout:0});
  assert.deepEqual(calls.map(c=>c.patch),[{resuming:false},{resuming:true,timeout:1},{resuming:false,timeout:0}]);
  assert.ok(calls.every(c=>c.method==='PATCH'&&c.url==='/v4/sessions/test-session'));
});

test('single range validation covers suffix, closed, open and oversized inputs',()=>{
  for(const range of ['bytes=0-','bytes=0-43','bytes=-192','BYTES=0-1']) assert.doesNotThrow(()=>validateLoadStreamRange(range,false));
  for(const range of ['bytes=0-1\n','bytes=0-1,3-4','bytes=9-1','bytes=-0','bytes=9007199254740992-','bytes=0-9007199254740992','bytes=-9007199254740992']) assert.throws(()=>validateLoadStreamRange(range,false),TypeError);
  assert.throws(()=>validateLoadStreamRange('bytes=0-',true),TypeError);
});

test('stats compatibility alias preserves native NodeLink CPU and detailed/frame data without mutating input',()=>{
  const input={players:2,playingPlayers:1,uptime:500,memory:{free:10,used:20,allocated:30,reservable:40},
    cpu:{cores:4,systemLoad:0.2,nodelinkLoad:0.15},
    frameStats:{sent:10,nulled:2,deficit:0,expected:10},
    detailedStats:{api:{requests:{stats:1},errors:{}},sources:{http:{success:1,failure:0}},playback:{events:{}}}};
  const output=normalizeBackendStats('nodelink',input);
  assert.equal(output.cpu.lavalinkLoad,0.15);
  assert.equal(output.cpu.nodelinkLoad,0.15);
  assert.equal(input.cpu.lavalinkLoad,undefined);
  assert.deepEqual(output.frameStats,input.frameStats);
  assert.deepEqual(output.detailedStats,input.detailedStats);
  assert.equal(normalizeBackendStats('lavalink',input),input);
  assert.equal(normalizeBackendStats('nodelink',{...input,cpu:{nodelinkLoad:NaN}}).cpu.lavalinkLoad,undefined);
  assert.equal(normalizeBackendStats('nodelink',{...input,cpu:{...input.cpu,lavalinkLoad:0}}).cpu.lavalinkLoad,0);
});

test('REST and WebSocket publish native NodeLink stats through the same compatibility projection',async t=>{
  const {node,manager}=createPlayer(t);
  node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  node.isNodeLink=true;
  const wire={players:2,playingPlayers:1,uptime:500,memory:{free:10,used:20,allocated:30,reservable:40},
    cpu:{cores:4,systemLoad:0.2,nodelinkLoad:0.15},frameStats:null,
    detailedStats:{api:{requests:{stats:1},errors:{}},sources:{},playback:{events:{}}}};
  const server=http.createServer((req,res)=>{
    assert.equal(req.url,'/v4/stats');
    res.setHeader('content-type','application/json');res.end(JSON.stringify(wire));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
  node.port=server.address().port;
  const result=await node.rest.getStats();
  assert.equal(result.cpu.lavalinkLoad,0.15);
  assert.equal(result.cpu.nodelinkLoad,0.15);
  assert.equal(result.frameStats,null);
  assert.deepEqual(result.detailedStats,wire.detailedStats);
  let raw;
  const detach=manager.on('nodeRaw',(_node,payload)=>{raw=payload});
  try{
    await node.message({data:JSON.stringify({op:'stats',...wire})});
    assert.equal(node.stats.cpu.lavalinkLoad,0.15);
    assert.equal(node.stats.cpu.nodelinkLoad,0.15);
    assert.equal(raw.cpu.lavalinkLoad,undefined);
    assert.equal(raw.op,'stats');
  }finally{detach();}
});


test('invalid REST and WebSocket stats do not replace the last valid scheduling snapshot',async t=>{
  const {node,manager}=createPlayer(t);
  node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  node.isNodeLink=true;
  const valid={players:2,playingPlayers:1,uptime:500,memory:{free:10,used:20,allocated:30,reservable:40},
    cpu:{cores:4,systemLoad:2,nodelinkLoad:0.15},frameStats:{sent:10,nulled:2,deficit:-1,expected:10}};
  let wire=valid;
  const server=http.createServer((_req,res)=>{
    res.setHeader('content-type','application/json');res.end(JSON.stringify(wire));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)}));
  node.port=server.address().port;
  await node.message({data:JSON.stringify({op:'stats',...valid})});
  const previous=node.stats,received=node.statsReceivedAt;
  assert.equal(node.getPenalties(),51);
  assert.equal(node.stats.cpu.systemLoad,2);
  let rawCount=0;const detach=manager.on('nodeRaw',()=>rawCount++);
  try {
    for(const malformed of [{players:0},{...valid,cpu:{...valid.cpu,cores:0}},{...valid,memory:{used:-1,allocated:10}},{...valid,frameStats:{sent:0,nulled:0,deficit:'bad'}},{...valid,detailedStats:{api:{requests:{stats:-1},errors:{}},sources:{},playback:{events:{}}}}]){
      wire=malformed;
      await assert.rejects(node.rest.getStats(),{code:'INVALID_PROTOCOL_RESPONSE'});
      await node.message({data:JSON.stringify({op:'stats',...malformed})});
      assert.equal(node.stats,previous);
      assert.equal(node.statsReceivedAt,received);
    }
    assert.equal(rawCount,5);
  } finally { detach(); }
  wire=valid;
  assert.deepEqual((await node.rest.getStats()).frameStats,valid.frameStats);
});

test('node probe cannot publish statistics from a replaced backend',async t=>{
  const {node}=createPlayer(t);
  const {deferred}=require('./helpers/player.cjs');
  const gate=deferred(),entered=deferred();
  node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
  node.rest.getStats=()=>{entered.resolve();return gate.promise;};
  const before=node.stats,received=node.statsReceivedAt;
  const pending=node.probe();
  await entered.promise;
  node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  gate.resolve({players:0,cpu:{systemLoad:0.2},memory:{used:10,allocated:100}});
  assert.equal(await pending,false);
  assert.equal(node.stats,before);
  assert.equal(node.statsReceivedAt,received);
});
