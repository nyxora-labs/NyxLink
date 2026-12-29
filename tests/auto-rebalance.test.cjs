const test=require('node:test');
const assert=require('node:assert/strict');
const {Node,BackendDetector}=require('../dist');
const {NodeState}=require('../dist/src/typings/types.js');
const {RecoveryQueue}=require('../dist/src/nodes/RecoveryQueue.js');
const {createPlayer,deferred}=require('./helpers/player.cjs');

function setup(t){
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {manager,node,player}=createPlayer(t);
  const backend=BackendDetector.detect({version:{semver:'4.3.0'}});
  node.backend=backend;node.sessionId='source';
  const target=new Node(manager,{identifier:'target',host:'127.0.0.1',port:2334,password:'test-only'});
  target.backend=backend;target.sessionId='target';target.connected=true;target.state=NodeState.READY;
  manager.nodes.nodes.set(target.identifier,target);
  t.after(()=>target.destroy());
  const sample=(which,load)=>which.message({data:JSON.stringify({op:'stats',players:1,playingPlayers:1,uptime:1000,
    memory:{used:10,free:90,allocated:100,reservable:200},cpu:{cores:4,systemLoad:load,lavalinkLoad:0.1},frameStats:null})});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const cycle=async(load=0.95,other=0.1,delta=30000)=>{
    t.mock.timers.tick(delta);
    await sample(target,other);await sample(node,load);await settle();
  };
  let moves=0;
  player.transferNode=async to=>{moves++;player.node=to;return true;};
  return {manager,node,target,player,sample,cycle,settle,moves:()=>moves};
}

test('autoRebalance is disabled by default and moves only after opt-in and healthy destination evidence',async t=>{
  const x=setup(t);
  await x.cycle();await x.cycle();await x.cycle();
  assert.equal(x.node.loadTrend.rebalanceCandidate,true);
  assert.equal(x.target.loadTrend.state,'healthy');
  assert.equal(x.moves(),0);
  x.manager.options.node.autoRebalance=true;
  await x.cycle();
  assert.equal(x.moves(),1);
  assert.equal(x.player.node,x.target);
  await x.cycle();assert.equal(x.moves(),1);
});

test('actively playing guilds, missing headroom and different backends are excluded',async t=>{
  const x=setup(t);
  x.manager.options.node.autoRebalance=true;x.player.playing=true;
  await x.cycle();await x.cycle();await x.cycle();
  assert.equal(x.moves(),0);
  x.player.paused=true;
  // An instantaneous load warning suppresses selection even before hysteresis changes.
  await x.cycle(.95,.75);
  assert.equal(x.moves(),0);
  x.target.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  x.target.isNodeLink=true;
  await x.cycle(.95,.1);await x.cycle(.95,.1);
  assert.equal(x.moves(),0);
});

test('failed maintenance is non-destructive and throttled even under repeated overloaded samples',async t=>{
  const x=setup(t);x.manager.options.node.autoRebalance=true;
  let attempts=0,failures=0;
  x.manager.on('playerRecoveryFailed',()=>failures++);
  x.player.transferNode=async()=>{attempts++;return false;};
  await x.cycle();await x.cycle();await x.cycle();
  assert.equal(attempts,1);
  for(let i=0;i<9;i++)await x.cycle();
  assert.equal(attempts,1);
  assert.equal(x.player.node,x.node);
  assert.equal(x.player.destroyed,false);
  assert.equal(failures,0);
  await x.cycle();
  assert.equal(attempts,2);
});

test('opportunistic recovery work cannot join a full recovery queue or jump its waiters',async()=>{
  const queue=new RecoveryQueue(1,2),gate=deferred(),events=[];
  const first=queue.run(async()=>{await gate.promise;events.push('first');return 1;},()=>0);
  const second=queue.run(async()=>{events.push('second');return 2;},()=>0);
  assert.equal(queue.tryRun(async()=>3),undefined);
  gate.resolve();
  assert.equal(await first,1);assert.equal(await second,2);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(await queue.tryRun(async()=>3),3);
  assert.deepEqual(events,['first','second']);
});


test('rebalance stats and OpenTelemetry distinguish admitted rejected, superseded and confirmed migrations',async t=>{
  const {OpenTelemetry}=require('../dist');
  const {playbackGuard}=require('../dist/src/players/PlaybackGuard.js');
  const x=setup(t);x.manager.options.node.autoRebalance=true;
  const spans=[],metrics=[],reports=[];
  const telemetry=new OpenTelemetry(x.manager,{
    tracer:{startSpan(name){return {setStatus(){},setAttribute(_key,value){this.outcome=value;},end(){spans.push([name,this.outcome]);}};}},
    meter:{createCounter(){return {add(){}};},createHistogram(name){return {record(value,attributes){metrics.push({name,value,attributes});}};}},
  });
  t.after(()=>telemetry.close());
  x.manager.on('playerNodeRebalance',(_player,report)=>{reports.push({...report});report.status='recovered';throw Error('private-observer');});
  assert.deepEqual(x.manager.nodes.getRebalanceStats(),{enabled:true,attempts:0,inFlight:0,recovered:0,failed:0,cancelled:0});
  x.player.transferNode=async()=>false;
  await x.cycle();await x.cycle();await x.cycle();
  assert.deepEqual(reports.map(r=>[r.status,r.reason]),[['failed','transfer-rejected']]);
  const stats=x.manager.nodes.getRebalanceStats();
  assert.equal(stats.failed,1);assert.equal(stats.attempts,1);assert.equal(stats.inFlight,0);
  stats.failed=9000;
  assert.equal(x.manager.nodes.getRebalanceStats().failed,1);
  const gate=deferred(),entered=deferred();
  x.player.transferNode=async()=>{playbackGuard(x.player).invalidate();entered.resolve();await gate.promise;return false;};
  await x.cycle(.95,.1,300000);
  // Both trend histories expired; require fresh separated load samples.
  await x.cycle();await x.cycle();
  await entered.promise;
  assert.equal(x.manager.nodes.getRebalanceStats().inFlight,1);
  playbackGuard(x.player).invalidate();gate.resolve();await x.settle();
  assert.deepEqual(reports.map(r=>[r.status,r.reason]),[['failed','transfer-rejected'],['cancelled','intent-cancelled']]);
  x.player.transferNode=async to=>{x.player.node=to;return true;};
  await x.cycle(.95,.1,300000);await x.cycle();await x.cycle();
  assert.deepEqual(reports.map(r=>[r.status,r.reason]),[['failed','transfer-rejected'],['cancelled','intent-cancelled'],['recovered','migrated']]);
  const final=x.manager.nodes.getRebalanceStats();
  assert.equal(final.attempts,3);assert.equal(final.failed,1);assert.equal(final.cancelled,1);assert.equal(final.recovered,1);assert.equal(final.inFlight,0);
  assert.ok(reports.every(r=>r.source===x.node.identifier&&r.target===x.target.identifier&&r.backend==='lavalink'&&r.durationMs>=0));
  assert.deepEqual(spans.filter(s=>s[0]==='nyxlink.rebalance').map(s=>s[1]),['error','cancelled','success']);
  const exported=metrics.filter(m=>m.attributes.operation==='nyxlink.rebalance');
  assert.deepEqual(exported.map(m=>m.attributes.outcome),['error','cancelled','success']);
  assert.doesNotMatch(JSON.stringify(exported),/test-node|target|private-observer|123456789012345678/);
});

test('private diagnostic route exposes only aggregate rebalance counters and requires authentication',async t=>{
  const x=setup(t);x.manager.options.node.autoRebalance=true;
  x.player.transferNode=async()=>{throw Error('private-transfer-error');};
  await x.cycle();await x.cycle();await x.cycle();
  const token='fixture-rebalance-metrics-private-token-32';
  const endpoint=await x.manager.startPrivateMetricsServer({token});
  t.after(()=>endpoint.close());
  assert.equal((await fetch(endpoint.url+'/rebalance')).status,401);
  const options={headers:{Authorization:'Bearer '+token}};
  const snapshot=await (await fetch(endpoint.url+'/rebalance',options)).json();
  assert.equal(snapshot.attempts,1);assert.equal(snapshot.failed,1);assert.equal(snapshot.inFlight,0);
  const metrics=await (await fetch(endpoint.url+'/metrics',options)).text();
  assert.match(metrics,/# TYPE nyxlink_rebalance_failed_total counter\nnyxlink_rebalance_failed_total 1/);
  assert.match(metrics,/# TYPE nyxlink_rebalance_in_flight gauge\nnyxlink_rebalance_in_flight 0/);
  assert.doesNotMatch(JSON.stringify(snapshot)+metrics,/private-transfer-error|test-node|123456789012345678|fixture-rebalance-metrics-private-token-32/);
});
