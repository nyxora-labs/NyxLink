const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {BackendDetector}=require('../dist');
const {createPlayer}=require('./helpers/player.cjs');
const {prepareSessionPatch,validateLoadStreamRange}=require('../dist/src/backends/ReleasedApiContracts');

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
