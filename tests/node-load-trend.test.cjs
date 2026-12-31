const test=require('node:test');
const assert=require('node:assert/strict');
const {BackendDetector}=require('../dist');
const {createPlayer,deferred}=require('./helpers/player.cjs');

function setup(t,kind='lavalink'){
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {node,manager,player}=createPlayer(t);
  node.backend=BackendDetector.detect({version:{semver:kind==='nodelink'?'3.10.0':'4.3.0'},isNodelink:kind==='nodelink'});
  node.isNodeLink=kind==='nodelink';
  node.sessionId='trend-session';
  const wire=(load,used=10)=>({
    players:1,playingPlayers:1,uptime:1000,memory:{free:90,used,allocated:100,reservable:200},
    cpu:{cores:4,systemLoad:load,...(kind==='nodelink'?{nodelinkLoad:0.1}:{lavalinkLoad:0.1})},frameStats:null,
  });
  const sample=async(load,used=10)=>node.message({data:JSON.stringify({op:'stats',...wire(load,used)})});
  const advance=async(load,used=10)=>{t.mock.timers.tick(30000);await sample(load,used);};
  return {node,manager,player,wire,sample,advance};
}

test('load trend distinguishes early warning, sustained overload and a confirmed recovery',async t=>{
  const {node,manager,player,sample,advance}=setup(t);
  let transfers=0;player.transferNode=async()=>{transfers++;return true;};
  assert.equal(node.loadTrend.state,'unknown');
  await sample(0.75);
  assert.equal(node.loadTrend.state,'observing');
  await advance(0.75);
  assert.equal(node.loadTrend.state,'observing');
  await advance(0.75);
  assert.equal(node.loadTrend.state,'elevated');
  assert.equal(node.loadTrend.rebalanceCandidate,false);
  await advance(0.9);await advance(0.9);
  assert.equal(node.loadTrend.rebalanceCandidate,false);
  await advance(0.9);
  assert.equal(node.loadTrend.state,'degraded');
  assert.equal(node.loadTrend.consecutiveOverloaded,3);
  assert.equal(node.loadTrend.rebalanceCandidate,true);
  assert.equal(node.loadTrend.cpuPercent,90);
  assert.equal(node.loadTrend.cpuMetric,'utilization');
  assert.equal(node.loadTrend.source,'websocket');
  const detached=manager.nodes.getLoadTrends().find(value=>value.identifier===node.identifier);
  assert.deepEqual(detached,node.loadTrend);
  detached.state='healthy';
  assert.equal(node.loadTrend.state,'degraded');
  await advance(0.1);
  assert.equal(node.loadTrend.state,'recovering');
  assert.equal(node.loadTrend.rebalanceCandidate,false);
  await advance(0.1);
  assert.equal(node.loadTrend.state,'healthy');
  assert.equal(transfers,0);
});

test('duplicate or rapidly repeated snapshots cannot create a sustained overload signal',async t=>{
  const {node,sample,advance}=setup(t);
  await sample(0.95);
  for(let i=0;i<12;i++){
    t.mock.timers.tick(1000);
    await sample(0.95);
  }
  assert.equal(node.loadTrend.sampleCount,1);
  assert.equal(node.loadTrend.rebalanceCandidate,false);
  await advance(0.95);
  assert.equal(node.loadTrend.consecutiveOverloaded,2);
  await advance(0.95);
  assert.equal(node.loadTrend.rebalanceCandidate,true);
  // A newer below-threshold snapshot suppresses a migration recommendation
  // immediately even when it is too recent to count toward recovery hysteresis.
  await sample(0.1);
  assert.equal(node.loadTrend.state,'degraded');
  assert.equal(node.loadTrend.rebalanceCandidate,false);
});

test('NodeLink trend measures load-average pressure, not raw CPU utilization',async t=>{
  const {node,sample,advance}=setup(t,'nodelink');
  await sample(3.5);await advance(3.5);await advance(3.5);
  assert.equal(node.loadTrend.cpuPercent,87.5);
  assert.equal(node.loadTrend.cpuMetric,'load-average-per-core');
  assert.equal(node.loadTrend.state,'degraded');
  assert.equal(node.stats.cpu.systemLoad,3.5);
  node.sessionId='new-session';
  assert.equal(node.loadTrend.state,'unknown');
  await advance(3.5);
  assert.equal(node.loadTrend.sampleCount,1);
  assert.equal(node.loadTrend.rebalanceCandidate,false);
});

test('unknown or stale evidence and changed thresholds reset qualifying load samples',async t=>{
  const {node,manager,sample,advance}=setup(t);
  await sample(0.9);await advance(0.9);await advance(0.9);
  assert.equal(node.loadTrend.state,'degraded');
  t.mock.timers.tick(120001);
  assert.equal(node.loadTrend.state,'unknown');
  await sample(0.9);
  assert.equal(node.loadTrend.sampleCount,1);
  manager.options.node.maxCpuLoad=95;
  assert.equal(node.loadTrend.state,'unknown');
  await advance(0.9);
  assert.equal(node.loadTrend.sampleCount,1);
  assert.equal(node.loadTrend.rebalanceCandidate,false);
  node.draining=true;
  assert.equal(node.loadTrend.state,'unknown');
});

test('only installed REST probe results contribute to trends, not late probe results',async t=>{
  const {node,wire,sample}=setup(t);
  node.rest.getStats=async()=>wire(0.9);
  assert.equal(await node.probe(),true);
  assert.equal(node.loadTrend.source,'rest');
  assert.equal(node.loadTrend.sampleCount,1);
  t.mock.timers.tick(30000);
  const gate=deferred(),entered=deferred();
  node.rest.getStats=()=>{entered.resolve();return gate.promise;};
  const pending=node.probe();
  await entered.promise;
  await sample(0.1);
  gate.resolve(wire(0.9));
  assert.equal(await pending,true);
  assert.equal(node.loadTrend.source,'websocket');
  assert.equal(node.loadTrend.sampleCount,2);
  assert.equal(node.loadTrend.consecutiveOverloaded,0);
  assert.equal(node.loadTrend.rebalanceCandidate,false);
});
