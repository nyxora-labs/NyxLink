const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {BackendDetector,NodeCircuitBreaker,HttpError,Node,NodeState}=require('../dist');
const {observeGuildAdmission,isGuildAdmissionRejection}=require('../dist/src/backends/NodeLinkAdmission');
const {createPlayer}=require('./helpers/player.cjs');
const guild='323456789012345678';
const other='423456789012345678';
const path='/v4/sessions/admission-fixture/players/'+guild;
const backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
const body=(message,pathname=path)=>({status:429,error:'Too Many Requests',message,path:pathname});
const scoped=message=>new HttpError(429,body(message),'5');

test('only exact official NodeLink guild-level admission errors with matching identity and path are scoped',()=>{
  for(const message of [
    `Guild ${guild} rate limit exceeded.`,
    `Guild ${guild} player is quarantined due to excessive command abuse.`,
    `Guild ${guild} player concurrency limit reached (2/2). Wait for previous action to finish.`,
  ]){
    const error=scoped(message);observeGuildAdmission(error,backend,guild,path);
    assert.equal(isGuildAdmissionRejection(error),true);
    assert.equal(error.statusCode,429);assert.equal(error.retryAfterMs,5000);assert.equal(error.retryable,true);
  }
  for(const error of [
    scoped(`Guild ${other} rate limit exceeded.`),
    scoped('IP rate limit exceeded.'),
    scoped('Global operation rate limit exceeded. Please retry shortly.'),
    scoped('Session admission-fixture rate limit exceeded.'),
    new HttpError(429,body(`Guild ${guild} rate limit exceeded.`,path+'/mix'),'5'),
    new HttpError(429,body(`Guild ${guild} rate limit exceeded.`)),
  ]){
    observeGuildAdmission(error,backend,guild,path);assert.equal(isGuildAdmissionRejection(error),false);
  }
  const older=scoped(`Guild ${guild} rate limit exceeded.`);
  observeGuildAdmission(older,BackendDetector.detect({version:{semver:'3.9.0'},isNodelink:true}),guild,path);
  assert.equal(isGuildAdmissionRejection(older),false);
});

test('guild pressure neither opens a healthy circuit nor extends an expired half-open probe',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const circuit=new NodeCircuitBreaker({failureThreshold:1,cooldownMs:100});
  const error=scoped(`Guild ${guild} rate limit exceeded.`);
  observeGuildAdmission(error,backend,guild,path);
  await assert.rejects(circuit.run(async()=>{throw error}),e=>e===error);
  assert.equal(circuit.state,'closed');
  await assert.rejects(circuit.run(async()=>{throw new HttpError(503)}));
  const retryAt=circuit.retryAt;
  t.mock.timers.tick(100);
  await assert.rejects(circuit.run(async()=>{throw error}),e=>e===error);
  assert.equal(circuit.state,'open');assert.equal(circuit.retryAt,retryAt);
  assert.equal(await circuit.run(async()=>42),42);assert.equal(circuit.state,'closed');
});

test('real player REST 429 isolates a throttled guild without retrying, but global pressure still opens the circuit',async t=>{
  let calls=0;let global=false;
  const server=http.createServer(async(req,res)=>{
    for await(const _ of req){}
    const pathname=new URL(req.url,'http://localhost').pathname;
    calls++;res.setHeader('content-type','application/json');
    if(pathname===path||global){
      res.writeHead(429,{'retry-after':'5'});
      res.end(JSON.stringify(body(global?'Global operation rate limit exceeded. Please retry shortly.':`Guild ${guild} rate limit exceeded.`,pathname)));
    }else{
      res.end(JSON.stringify({guildId:other,volume:40}));
    }
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const {manager}=createPlayer(t);
  manager.options.node={circuitBreaker:{failureThreshold:1,cooldownMs:100}};
  const node=new Node(manager,{identifier:'admission-node',host:'127.0.0.1',port:server.address().port,password:'test-only',secure:false});
  node.connected=true;node.state=NodeState.READY;node.sessionId='admission-fixture';node.backend=backend;node.isNodeLink=true;
  t.after(async()=>{await node.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  await assert.rejects(node.rest.updatePlayer(guild,{volume:40}),e=>e.statusCode===429&&e.retryAfterMs===5000);
  assert.equal(node.circuit.state,'closed');assert.equal(calls,1);
  assert.equal((await node.rest.updatePlayer(other,{volume:40})).volume,40);assert.equal(calls,2);
  global=true;
  await assert.rejects(node.rest.updatePlayer(other,{volume:40}),{statusCode:429});
  assert.equal(node.circuit.state,'open');assert.equal(calls,3);
  await assert.rejects(node.rest.updatePlayer(other,{volume:40}),{code:'CIRCUIT_OPEN'});
  assert.equal(calls,3);
});
