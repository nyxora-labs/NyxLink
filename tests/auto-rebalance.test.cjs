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


function activeFixture(x){
  const {createTrack}=require('./helpers/player.cjs');
  const track=createTrack('active-rebalance-fixture');
  track.backend='lavalink';
  x.player.current=track;x.player.playing=true;x.player.paused=false;
  return track;
}

async function position(t,x,pos,delta=5000,overrides={}){
  t.mock.timers.tick(delta);
  await x.node.message({data:JSON.stringify({op:'playerUpdate',guildId:x.player.guildId,state:{
    connected:true,position:pos,time:Date.now(),ping:30,...overrides,
  }})});
}
async function overloaded(_t,x){
  await x.sample(x.node,.95);await x.settle();
}

test('active rebalance requires both opt-ins and two fresh advancing gateway updates',async t=>{
  const x=setup(t);activeFixture(x);
  x.manager.options.node.autoRebalancePlaying=true;
  await x.cycle();await x.cycle();await x.cycle();
  await position(t,x,10000);await position(t,x,15000);
  await overloaded(t,x);assert.equal(x.moves(),0);
  x.manager.options.node.autoRebalance=true;
  await position(t,x,20000);
  await overloaded(t,x);assert.equal(x.moves(),0);
  await position(t,x,25000);
  await overloaded(t,x);assert.equal(x.moves(),1);
  assert.equal(x.player.node,x.target);
});

test('active rebalance rejects stale, duplicate, near-end, non-seekable and cross-session evidence',async t=>{
  const x=setup(t),track=activeFixture(x);
  x.manager.options.node.autoRebalance=true;x.manager.options.node.autoRebalancePlaying=true;
  await x.cycle();await x.cycle();await x.cycle();
  await position(t,x,10000);await position(t,x,10000);
  await overloaded(t,x);assert.equal(x.moves(),0);
  await position(t,x,15000);t.mock.timers.tick(15001);
  await overloaded(t,x);assert.equal(x.moves(),0);
  await position(t,x,155000);await position(t,x,160000);
  await overloaded(t,x);assert.equal(x.moves(),0);
  track.isStream=true;await position(t,x,20000);await position(t,x,25000);
  await overloaded(t,x);assert.equal(x.moves(),0);
  track.isStream=false;track.isSeekable=false;
  await position(t,x,30000);await position(t,x,35000);
  await overloaded(t,x);assert.equal(x.moves(),0);
  track.isSeekable=true;
  // A new source session invalidates both load and playback evidence.
  x.node.sessionId='new-source';await x.cycle();await x.cycle();await x.cycle();
  assert.equal(x.moves(),0);
  await position(t,x,40000);await overloaded(t,x);assert.equal(x.moves(),0);
  await position(t,x,45000);await overloaded(t,x);assert.equal(x.moves(),1);
});

test('active NodeLink remains excluded even with both opt-ins and fresh player updates',async t=>{
  const x=setup(t);activeFixture(x).backend='nodelink';
  for(const node of [x.node,x.target]){
    node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
  }
  x.manager.options.node.autoRebalance=true;x.manager.options.node.autoRebalancePlaying=true;
  await x.cycle(3.8,.1);await x.cycle(3.8,.1);await x.cycle(3.8,.1);
  await position(t,x,10000);await position(t,x,15000);
  await x.sample(x.node,3.8);await x.settle();
  assert.equal(x.node.loadTrend.rebalanceCandidate,true);
  assert.equal(x.target.loadTrend.state,'healthy');
  assert.equal(x.moves(),0);
});

test('guarded active rebalance uses actual migration restoration and preserves acknowledged position, volume and filters',{timeout:5000},async t=>{
  const {Player}=require('../dist');
  const x=setup(t),track=activeFixture(x);
  x.manager.options.node.autoRebalance=true;x.manager.options.node.autoRebalancePlaying=true;
  x.player.transferNode=Player.prototype.transferNode.bind(x.player);
  x.player.voice.connect=async()=>{};
  x.player.volume=73;x.player.filters.volume=.8;
  const requests=[];
  x.target.rest.updatePlayer=async(guildId,payload)=>{requests.push(payload);return {guildId,...payload};};
  x.target.rest.destroyPlayer=async()=>null;
  let cleanups=0;x.node.rest.destroyPlayer=async()=>{cleanups++;};
  await x.cycle();await x.cycle();await x.cycle();
  await position(t,x,20000);await position(t,x,25000);
  const completed=deferred();x.manager.once('playerNodeRebalance',(_player,report)=>completed.resolve(report));
  await overloaded(t,x);
  assert.equal((await completed.promise).status,'recovered');
  assert.equal(x.player.node,x.target);
  assert.equal(x.player.current,track);
  assert.equal(x.player.current.position,25000);
  assert.equal(x.player.playing,true);assert.equal(x.player.paused,false);
  const restored=requests.find(request=>request.track?.encoded===track.encoded);
  assert.equal(restored.position,25000);
  assert.equal(restored.volume,73);assert.equal(restored.filters.volume,.8);
  assert.equal(cleanups,1);assert.equal(x.manager.nodes.getRebalanceStats().recovered,1);
});

test('confirmed idle players are preferred to a registered active candidate',async t=>{
  const {Player}=require('../dist');
  const x=setup(t);activeFixture(x);
  x.manager.options.node.autoRebalance=true;x.manager.options.node.autoRebalancePlaying=true;
  await x.cycle();await x.cycle();await x.cycle();
  await position(t,x,20000);await position(t,x,25000);
  const idle=new Player(x.manager,x.node,{guildId:'323456789012345678',voiceChannelId:'423456789012345678'});
  idle.stopHealthCheck();
  x.manager.players.players.set(idle.guildId,idle);
  let idleMoves=0;idle.transferNode=async to=>{idleMoves++;idle.node=to;return true;};
  await overloaded(t,x);
  assert.equal(idleMoves,1);assert.equal(x.moves(),0);
});


async function nativeFixture(t){
  const x=setup(t),track=activeFixture(x);track.backend='nodelink';
  for(const node of [x.node,x.target]){
    node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
  }
  x.manager.options.node.autoRebalance=true;x.manager.options.node.autoRebalancePlaying=true;
  x.manager.options.node.autoRebalancePlayingNodeLink=true;
  await x.player.clearFading();await x.player.clearCrossfade();
  await x.player.setLoudnessNormalizer(false);
  await x.player.updatePlayer({ducking:false});
  await x.player.clearNextTrack();
  assert.equal(x.player.canRebalanceNodeLinkAudio(),true);
  const remote=()=>({guildId:x.player.guildId,track:track.toJSON(),volume:x.player.volume,paused:false,
    state:{connected:true,position:track.position,time:Date.now(),ping:30},fading:{enabled:false},
    crossfade:{enabled:false},loudnessNormalizer:false,filters:{},voice:{token:'private-voice-fixture'}});
  x.node.rest.getPlayer=async(_guild,options)=>{assert.ok(options.signal);assert.equal(options.timeoutMs,2000);return remote();};
  x.node.rest.getMixLayers=async(_guild,options)=>{assert.ok(options.signal);assert.equal(options.timeoutMs,2000);return {mixes:[]};};
  await x.cycle(3.8,.1);await x.cycle(3.8,.1);await x.cycle(3.8,.1);
  await position(t,x,20000);await position(t,x,25000);
  return {...x,track,remote,trigger:async()=>{await x.sample(x.node,3.8);await x.settle();}};
}

test('third opt-in permits simple NodeLink active rebalancing after both confirmed native reads',{timeout:5000},async t=>{
  const x=await nativeFixture(t);
  x.manager.options.node.autoRebalancePlayingNodeLink=false;
  await x.trigger();assert.equal(x.moves(),0);
  x.manager.options.node.autoRebalancePlayingNodeLink=true;
  const completed=deferred();x.manager.once('playerNodeRebalance',(_,report)=>completed.resolve(report));
  await x.trigger();
  assert.equal((await completed.promise).status,'recovered');
  assert.equal(x.moves(),1);assert.equal(x.player.node,x.target);
});

test('NodeLink native preflight rejects actual active layers',{timeout:5000},async t=>{
  const x=await nativeFixture(t);
  x.node.rest.getMixLayers=async()=>({mixes:[{id:'fixture-mix',track:x.track.toJSON(),volume:.5,position:1000,startTime:1}]});
  const completed=deferred();x.manager.once('playerNodeRebalance',(_,report)=>completed.resolve(report));
  await x.trigger();
  assert.equal((await completed.promise).reason,'native-state-unsafe');
  assert.equal(x.moves(),0);assert.equal(x.player.node,x.node);
});

test('NodeLink preflight cancels even when an intervening command has finished before the read',{timeout:5000},async t=>{
  const x=await nativeFixture(t),entered=deferred(),gate=deferred();
  x.node.rest.getPlayer=async()=>{entered.resolve();await gate.promise;return x.remote();};
  const completed=deferred();x.manager.once('playerNodeRebalance',(_,report)=>completed.resolve(report));
  await x.trigger();await entered.promise;
  await x.player.updatePlayer({volume:x.player.volume});
  assert.equal(x.player.pendingCommands,0);
  gate.resolve();
  assert.equal((await completed.promise).reason,'intent-cancelled');
  assert.equal(x.moves(),0);
});

test('a rejected or missing NodeLink state read is fail-closed and does not report raw errors',{timeout:5000},async t=>{
  const x=await nativeFixture(t);
  x.node.rest.getPlayer=async()=>{throw Error('private-backend-token');};
  const completed=deferred();x.manager.once('playerNodeRebalance',(_,report)=>completed.resolve(report));
  await x.trigger();
  const report=await completed.promise;
  assert.equal(report.reason,'native-state-unavailable');assert.equal(x.moves(),0);
  assert.doesNotMatch(JSON.stringify(report),/private-backend-token|private-voice-fixture/);
});

test('native clear acknowledgements are invalidated on replacement session',async t=>{
  const x=await nativeFixture(t);
  x.node.sessionId='replacement-source';
  assert.equal(x.player.canRebalanceNodeLinkAudio(),false);
  await x.trigger();assert.equal(x.moves(),0);
});


test('simple NodeLink maintenance restores the acknowledged disabled ducking intent on the destination',{timeout:5000},async t=>{
  const {Player}=require('../dist');
  const x=await nativeFixture(t);
  x.player.transferNode=Player.prototype.transferNode.bind(x.player);
  x.player.voice.connect=async()=>{};
  const requests=[];
  x.target.rest.updatePlayer=async(guildId,payload)=>{requests.push(payload);return {guildId,...payload};};
  x.target.rest.destroyPlayer=async()=>null;
  x.node.rest.destroyPlayer=async()=>null;
  const done=deferred();x.manager.once('playerNodeRebalance',(_,report)=>done.resolve(report));
  await x.trigger();
  assert.equal((await done.promise).status,'recovered');
  const restored=requests.find(request=>request.track?.encoded===x.track.encoded);
  assert.equal(restored.ducking,false);assert.equal(restored.fading.enabled,false);
  assert.equal(restored.crossfade.enabled,false);assert.equal(restored.loudnessNormalizer,false);
  assert.equal(restored.position,25000);assert.equal(x.player.node,x.target);
});

function crossFixture(t, reverse=false, idle=false) {
  const x=setup(t);
  const lavalink=BackendDetector.detect({version:{semver:'4.3.0'},sourceManagers:['youtube']});
  const nodelink=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true,sourceManagers:['youtube']});
  x.node.backend=reverse?nodelink:lavalink;x.node.isNodeLink=reverse;
  x.target.backend=reverse?lavalink:nodelink;x.target.isNodeLink=!reverse;
  if(!idle){const track=activeFixture(x);track.backend=x.node.backend.kind;track.position=25000;x.player.paused=true;}
  x.manager.options.node.autoRebalance=true;
  x.manager.options.node.autoRebalanceCrossBackend=true;
  const remote=()=>({guildId:x.player.guildId,track:x.player.current?.toJSON()??null,
    paused:x.player.paused,volume:x.player.volume,state:{connected:true,position:x.player.current?.position??0,time:Date.now(),ping:30},
    fading:{enabled:false},crossfade:{enabled:false},loudnessNormalizer:false,filters:{},voice:{token:'private-cross-voice'}});
  let reads=0,mixes=0;
  x.node.rest.getPlayer=async(_guild,options)=>{reads++;assert.ok(options.signal);return remote();};
  x.node.rest.getMixLayers=async()=>{mixes++;return {mixes:[]};};
  const cycle=()=>x.cycle(reverse?3.8:.95,.1);
  return {...x,cycle,remote,reads:()=>reads,mixes:()=>mixes};
}
async function crossCycles(x){await x.cycle();await x.cycle();await x.cycle();}

test('cross-backend maintenance is explicit and uses exact resolution for a paused track', {timeout:5000},async t=>{
  const {Player}=require('../dist');
  const x=crossFixture(t); const track=x.player.current;
  x.manager.options.node.autoRebalanceCrossBackend=false;
  await crossCycles(x);assert.equal(x.moves(),0);assert.equal(x.reads(),0);
  x.manager.options.node.autoRebalanceCrossBackend=true;
  x.player.transferNode=Player.prototype.transferNode.bind(x.player);
  x.player.voice.connect=async()=>{};
  let loads=0,deletes=0;
  x.target.rest.loadTracks=async uri=>{loads++;assert.equal(uri,track.getInfo().uri);return {loadType:'track',data:{...track.toJSON(),encoded:'cross-encoding'}};};
  x.target.rest.updatePlayer=async(guildId,payload)=>({guildId,...payload});
  x.target.rest.destroyPlayer=async()=>null;
  x.node.rest.destroyPlayer=async()=>{deletes++;};
  const done=deferred();x.manager.once('playerNodeRebalance',(_,report)=>done.resolve(report));
  await x.cycle();
  assert.equal((await done.promise).status,'recovered');
  assert.equal(loads,1);assert.equal(deletes,1);assert.equal(x.reads(),1);assert.equal(x.mixes(),0);
  assert.equal(x.player.node,x.target);assert.equal(x.player.current.encoded,'cross-encoding');
  assert.equal(x.player.current.position,25000);assert.equal(x.player.paused,true);
});

test('idle cross-backend maintenance requires an explicit null remote track',async t=>{
  const x=crossFixture(t,false,true);
  let strict;
  x.player.transferNode=async(to,exact)=>{strict=exact;x.player.node=to;return true;};
  await crossCycles(x);
  assert.equal(strict,true);assert.equal(x.player.node,x.target);assert.equal(x.reads(),1);
});

test('paused NodeLink can move to Lavalink only after disabled native state is confirmed',{timeout:5000},async t=>{
  const {Player}=require('../dist');
  const x=crossFixture(t,true),track=x.player.current;
  await x.player.clearFading();await x.player.clearCrossfade();
  await x.player.setLoudnessNormalizer(false);await x.player.updatePlayer({ducking:false});await x.player.clearNextTrack();
  x.player.transferNode=Player.prototype.transferNode.bind(x.player);
  x.player.voice.connect=async()=>{};
  x.target.rest.loadTracks=async uri=>{assert.equal(uri,track.getInfo().uri);return {loadType:'track',data:{...track.toJSON(),encoded:'lavalink-encoding'}};};
  const updates=[];
  x.target.rest.updatePlayer=async(guildId,payload)=>{updates.push(payload);return {guildId,...payload};};
  x.target.rest.destroyPlayer=async()=>null;
  const done=deferred();x.manager.once('playerNodeRebalance',(_,report)=>done.resolve(report));
  await crossCycles(x);
  assert.equal((await done.promise).status,'recovered');
  assert.equal(x.player.node,x.target);assert.equal(x.reads(),1);assert.equal(x.mixes(),1);
  assert.equal(x.player.current.encoded,'lavalink-encoding');assert.equal(x.player.paused,true);
  const restored=updates.find(payload=>payload.track?.encoded==='lavalink-encoding');
  assert.equal(restored.position,25000);
  assert.equal(restored.fading,undefined);assert.equal(restored.crossfade,undefined);assert.equal(restored.ducking,undefined);
});

test('cross-backend maintenance excludes active playback, queue/history and filters',async t=>{
  const x=crossFixture(t);
  x.player.paused=false;x.manager.options.node.autoRebalancePlaying=true;
  await crossCycles(x);assert.equal(x.moves(),0);
  x.player.paused=true;x.player.queue.add(require('./helpers/player.cjs').createTrack('queued'));
  await x.cycle();assert.equal(x.moves(),0);
  x.player.queue.clear();x.player.previous.push(require('./helpers/player.cjs').createTrack('history'));
  await x.cycle();assert.equal(x.moves(),0);
  x.player.previous.length=0;x.player.filters.volume=.8;
  await x.cycle();assert.equal(x.moves(),0);assert.equal(x.reads(),0);
});

test('cross-backend maintenance refuses nonempty remote filters',async t=>{
  const x=crossFixture(t);
  x.node.rest.getPlayer=async()=>({...x.remote(),filters:{volume:.5}});
  const done=deferred();x.manager.once('playerNodeRebalance',(_,report)=>done.resolve(report));
  await crossCycles(x);
  assert.equal((await done.promise).reason,'native-state-unsafe');assert.equal(x.moves(),0);assert.equal(x.player.node,x.node);
});

test('cross-backend maintenance cancels when queue changes during exact lookup',{timeout:5000},async t=>{
  const {Player}=require('../dist');
  const x=crossFixture(t),track=x.player.current;
  x.player.transferNode=Player.prototype.transferNode.bind(x.player);
  const entered=deferred(),gate=deferred();
  x.target.rest.loadTracks=async()=>{entered.resolve();await gate.promise;return {loadType:'track',data:{...track.toJSON(),encoded:'cross-encoding'}};};
  let updates=0,deletes=0;
  x.target.rest.updatePlayer=async()=>{updates++;};
  x.node.rest.destroyPlayer=async()=>{deletes++;};
  const done=deferred();x.manager.once('playerNodeRebalance',(_,report)=>done.resolve(report));
  await crossCycles(x);await entered.promise;
  x.player.queue.add(require('./helpers/player.cjs').createTrack('new-intent'));gate.resolve();
  assert.notEqual((await done.promise).status,'recovered');
  assert.equal(x.player.node,x.node);assert.equal(x.player.current,track);
  assert.equal(updates,0);assert.equal(deletes,0);
});

test('same-backend headroom is preferred over a cross-backend destination',async t=>{
  const x=crossFixture(t);
  const same=new Node(x.manager,{identifier:'same-backend',host:'127.0.0.1',port:2335,password:'test-only'});
  same.backend=x.node.backend;same.sessionId='same';same.connected=true;same.state=NodeState.READY;
  x.manager.nodes.nodes.set(same.identifier,same);t.after(()=>same.destroy());
  let exact;
  x.player.transferNode=async(to,flag)=>{exact=flag;x.player.node=to;return true;};
  for(let i=0;i<3;i++){await x.sample(same,.1);await x.cycle();}
  assert.equal(x.player.node,same);assert.equal(exact,undefined);assert.equal(x.reads(),0);
});
test('cross-backend eligibility requires an advertised provider and verified release',async t=>{
  const x=crossFixture(t);
  const {canCrossBackendRebalance}=require('../dist/src/nodes/CrossBackendRebalance.js');
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),true);
  x.target.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.target.backend=BackendDetector.detect({version:{semver:'3.11.0'},isNodelink:true,sourceManagers:['youtube']});
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
});

function portableQueueFixture(t,reverse=false){
  const {Player}=require('../dist'),{createTrack}=require('./helpers/player.cjs');
  const x=crossFixture(t,reverse);
  x.manager.options.node.autoRebalanceCrossBackendQueue=true;
  const queued=createTrack('queue-portable'),history=createTrack('history-portable');
  queued.backend=x.node.backend.kind;history.backend=x.node.backend.kind;
  queued.userData.custom='keep';queued.origin='fixture-origin';queued.setRequester({id:'fixture-requester'});
  queued.retries=2;history.position=history.duration;
  x.player.queue.add(queued);x.player.previous.push(history);
  const track=x.player.current,entries=[track,queued,history],calls=[];
  x.player.transferNode=Player.prototype.transferNode.bind(x.player);
  x.player.voice.connect=async()=>{};
  let updates=0,deletes=0;
  x.target.rest.updatePlayer=async(guildId,payload)=>{updates++;return {guildId,...payload};};
  x.target.rest.destroyPlayer=async()=>null;
  x.node.rest.destroyPlayer=async()=>{deletes++;};
  const load=async uri=>{
    calls.push(uri);const original=entries.find(entry=>entry.getInfo().uri===uri);
    assert.ok(original);return {loadType:'track',data:{...original.toJSON(),encoded:'target-'+original.encoded}};
  };
  x.target.rest.loadTracks=load;
  const finished=()=>{const done=deferred();x.manager.once('playerNodeRebalance',(_,report)=>done.resolve(report));return done.promise;};
  return {...x,queued,history,track,calls,load,finished,updates:()=>updates,deletes:()=>deletes};
}
test('bounded queue/history cross migration installs all destination encodings and persists order',{timeout:5000},async t=>{
  const x=portableQueueFixture(t);
  const duplicate=x.queued.clone();duplicate.userData.custom='separate';
  x.player.queue.add(duplicate);
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'recovered');
  assert.equal(x.player.node,x.target);assert.equal(x.calls.length,4);assert.equal(x.deletes(),1);
  assert.deepEqual(x.player.queue.tracks.map(track=>track.encoded),['target-'+x.queued.encoded,'target-'+x.queued.encoded]);
  assert.notEqual(x.player.queue.first,x.queued);assert.notEqual(x.player.queue.tracks[0],x.player.queue.tracks[1]);
  assert.deepEqual(x.player.queue.tracks.map(track=>track.userData.custom),['keep','separate']);
  assert.equal(x.player.queue.first.requester.id,'fixture-requester');
  assert.equal(x.player.queue.first.origin,'fixture-origin');assert.equal(x.player.queue.first.retries,2);
  assert.equal(x.player.previous[0].position,x.history.duration);assert.equal(x.player.previous[0].backend,'nodelink');
  assert.equal(x.queued.backend,'lavalink');assert.equal(x.history.backend,'lavalink');
  await x.manager.database.flush();
  const stored=await x.manager.database.get('players.'+x.player.guildId);
  assert.equal(stored.node,x.target.identifier);assert.deepEqual(stored.queue.map(track=>track.backend),['nodelink','nodelink']);
  assert.equal(stored.previous[0].encoded,'target-'+x.history.encoded);
});
test('unresolvable queue recording aborts before restoring any destination player',{timeout:5000},async t=>{
  const x=portableQueueFixture(t);
  x.target.rest.loadTracks=async uri=>uri===x.queued.getInfo().uri?{loadType:'empty',data:{}}:x.load(uri);
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'failed');
  assert.equal(x.player.node,x.node);assert.equal(x.player.current,x.track);
  assert.equal(x.player.queue.first,x.queued);assert.equal(x.player.previous[0],x.history);
  assert.equal(x.updates(),0);assert.equal(x.deletes(),0);
});
test('queue edits during bounded list resolution are not discarded',{timeout:5000},async t=>{
  const x=portableQueueFixture(t),{createTrack}=require('./helpers/player.cjs');
  const entered=deferred(),gate=deferred();
  x.target.rest.loadTracks=async uri=>{if(uri===x.queued.getInfo().uri){entered.resolve();await gate.promise;}return x.load(uri);};
  const done=x.finished();await crossCycles(x);await entered.promise;
  const added=createTrack('user-new');x.player.queue.add(added);gate.resolve();
  assert.notEqual((await done).status,'recovered');
  assert.deepEqual(x.player.queue.tracks,[x.queued,added]);assert.equal(x.player.node,x.node);
  assert.equal(x.updates(),0);assert.equal(x.deletes(),0);
});
test('failed owner persistence rolls back original queue/history and retains concurrent additions',{timeout:5000},async t=>{
  const x=portableQueueFixture(t),{createTrack}=require('./helpers/player.cjs');
  const set=x.manager.database.set.bind(x.manager.database),added=createTrack('concurrent-user-entry');
  const key='players.'+x.player.guildId+'.node';
  let failed=false;
  x.manager.database.set=async(k,v)=>{
    if(!failed&&k===key&&v===x.target.identifier){failed=true;x.player.queue.add(added);throw Error('owner write rejected');}
    return set(k,v);
  };
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'failed');assert.equal(failed,true);
  assert.equal(x.player.node,x.node);assert.equal(x.player.current,x.track);
  assert.deepEqual(x.player.queue.tracks,[x.queued,added]);assert.deepEqual(x.player.previous,[x.history]);
  assert.equal(x.deletes(),0);
  await x.manager.database.flush();
  const stored=await x.manager.database.get('players.'+x.player.guildId);
  assert.equal(stored.node,x.node.identifier);assert.deepEqual(stored.queue.map(t=>t.encoded),[x.queued.encoded,added.encoded]);
});
test('queue flag, total entry cap and recording provenance are enforced before REST',async t=>{
  const x=portableQueueFixture(t);
  const {canCrossBackendRebalance}=require('../dist/src/nodes/CrossBackendRebalance.js');
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),true);
  x.manager.options.node.autoRebalanceCrossBackendQueue=false;
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.manager.options.node.autoRebalanceCrossBackendQueue=true;
  x.queued.backend='nodelink';assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.queued.backend='lavalink';
  for(let i=0;i<7;i++)x.player.queue.add(x.queued.clone());
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  assert.equal(x.reads(),0);
});

async function staticFilterFixture(t,reverse=false){
  const {Player}=require('../dist'),x=crossFixture(t,reverse);
  const flags=['equalizer','channelMix','karaoke','distortion','tremolo','vibrato','rotation'];
  x.node.backend=BackendDetector.detect({version:{semver:reverse?'3.10.0':'4.3.0'},isNodelink:reverse,sourceManagers:['youtube'],filters:flags});
  x.target.backend=BackendDetector.detect({version:{semver:reverse?'4.3.0':'3.10.0'},isNodelink:!reverse,sourceManagers:['youtube'],filters:flags});
  if(reverse){await x.player.clearFading();await x.player.clearCrossfade();await x.player.setLoudnessNormalizer(false);await x.player.updatePlayer({ducking:false});await x.player.clearNextTrack();}
  x.manager.options.node.autoRebalanceCrossBackendFilters=true;
  x.player.filters.setEqualizer([{band:2,gain:.25},{band:0,gain:-.1}]).setChannelMix({leftToRight:.25});
  const local=()=>x.player.filters.toPayload();
  const wire=(node,filters)=>node.isNodeLink?{filters:{...filters,...(filters.equalizer?{equalizer:{bands:filters.equalizer}}:{})}}:{...filters,pluginFilters:{}};
  const remote=x.remote,track=x.player.current;
  x.node.rest.getPlayer=async()=>({...remote(),filters:wire(x.node,local())});
  x.player.transferNode=Player.prototype.transferNode.bind(x.player);x.player.voice.connect=async()=>{};
  x.target.rest.loadTracks=async()=>({loadType:'track',data:{...track.toJSON(),encoded:'filter-destination'}});
  let restored,reads=0,deletes=0,targetDeletes=0;
  x.target.rest.updatePlayer=async(guildId,payload)=>{if(payload.filters)restored=payload.filters;return {guildId,...payload};};
  x.target.rest.getPlayer=async()=>{reads++;return {...remote(),filters:wire(x.target,restored)};};
  x.target.rest.destroyPlayer=async()=>{targetDeletes++;};
  x.node.rest.destroyPlayer=async()=>{deletes++;};
  const finished=()=>{const done=deferred();x.manager.once('playerNodeRebalance',(_,report)=>done.resolve(report));return done.promise;};
  return {...x,remote,local,wire,track,finished,destReads:()=>reads,deletes:()=>deletes,targetDeletes:()=>targetDeletes,restored:()=>restored};
}
for(const reverse of [false,true])test('static filter settings survive cross-backend handoff '+(reverse?'NodeLink to Lavalink':'Lavalink to NodeLink'),{timeout:5000},async t=>{
  const x=await staticFilterFixture(t,reverse);
  assert.deepEqual(x.player.filters.getCrossBackendPortability(x.target),{portable:true,transferable:['equalizer','channelMix'],blocked:[]});
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'recovered');assert.equal(x.destReads(),1);assert.equal(x.deletes(),1);
  assert.equal(x.player.node,x.target);
  assert.deepEqual(x.restored().equalizer,[{band:0,gain:-.1},{band:2,gain:.25}]);
  assert.deepEqual(x.restored().channelMix,{leftToRight:.25});
});
test('static filter opt-in and capability matrix reject unsupported/malformed settings',async t=>{
  const x=await staticFilterFixture(t);
  const {canCrossBackendRebalance}=require('../dist/src/nodes/CrossBackendRebalance.js');
  x.manager.options.node.autoRebalanceCrossBackendFilters=false;
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.manager.options.node.autoRebalanceCrossBackendFilters=true;
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),true);
  x.player.filters.setVolume(.8);assert.equal(x.player.filters.getCrossBackendPortability(x.target).portable,false);
  assert.ok(x.player.filters.getCrossBackendPortability(x.target).blocked.includes('volume'));
  x.player.filters.remove('volume').setChannelMix({leftToRight:2});
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.player.filters.setChannelMix({leftToRight:.25});
  x.target.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true,sourceManagers:['youtube'],filters:['equalizer']});
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
});
test('mismatched source filter state does not initiate restoration',{timeout:5000},async t=>{
  const x=await staticFilterFixture(t);
  x.node.rest.getPlayer=async()=>({...x.remote(),filters:{equalizer:[{band:0,gain:.5}]}});
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).reason,'native-state-unsafe');assert.equal(x.player.node,x.node);
  assert.equal(x.restored(),undefined);assert.equal(x.destReads(),0);assert.equal(x.deletes(),0);
});
test('destination filter mismatch rolls back and does not clean source',{timeout:5000},async t=>{
  const x=await staticFilterFixture(t);
  x.target.rest.getPlayer=async()=>({...x.remote(),filters:{filters:{}}});
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'failed');
  assert.equal(x.player.node,x.node);assert.equal(x.player.current,x.track);
  assert.equal(x.deletes(),0);assert.equal(x.targetDeletes(),1);
});
test('changes to local filter intent during exact resolution prevent handoff',{timeout:5000},async t=>{
  const x=await staticFilterFixture(t),entered=deferred(),gate=deferred(),load=x.target.rest.loadTracks;
  x.target.rest.loadTracks=async()=>{entered.resolve();await gate.promise;return load();};
  const done=x.finished();await crossCycles(x);await entered.promise;
  x.player.filters.setChannelMix({leftToRight:.5});gate.resolve();
  assert.notEqual((await done).status,'recovered');assert.equal(x.player.node,x.node);
  assert.equal(x.restored(),undefined);assert.equal(x.deletes(),0);
});

test('karaoke and distortion configuration can migrate with the existing filter opt-in',{timeout:5000},async t=>{
  const x=await staticFilterFixture(t);
  x.player.filters.setKaraoke({level:.65,filterBand:1234.123}).setDistortion({sinScale:.75,offset:.15});
  const {canCrossBackendRebalance}=require('../dist/src/nodes/CrossBackendRebalance.js');
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),true);
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'recovered');assert.equal(x.player.node,x.target);
  assert.deepEqual(x.restored().karaoke,{level:.65,filterBand:1234.123});
  assert.deepEqual(x.restored().distortion,{sinScale:.75,offset:.15});
  assert.equal(x.destReads(),1);assert.equal(x.deletes(),1);
});
test('modulation requires separate opt-in and explicit tremolo/vibrato parameters',{timeout:5000},async t=>{
  const x=await staticFilterFixture(t,true);
  const {canCrossBackendRebalance}=require('../dist/src/nodes/CrossBackendRebalance.js');
  x.player.filters.setTremolo({frequency:3,depth:.4}).setVibrato({frequency:4,depth:.3}).setRotation({rotationHz:.2});
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.manager.options.node.autoRebalanceCrossBackendModulation=true;
  x.player.filters.setVibrato({frequency:4});assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.player.filters.setVibrato({frequency:4,depth:.3});
  assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),true);
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'recovered');assert.equal(x.player.node,x.target);
  assert.deepEqual(x.restored().tremolo,{frequency:3,depth:.4});
  assert.deepEqual(x.restored().vibrato,{frequency:4,depth:.3});assert.deepEqual(x.restored().rotation,{rotationHz:.2});
  assert.equal(x.destReads(),1);assert.equal(x.deletes(),1);
});
test('matching parameter names do not admit rate, low-pass, or native filter state',async t=>{
  const x=await staticFilterFixture(t);
  x.manager.options.node.autoRebalanceCrossBackendModulation=true;
  const {canCrossBackendRebalance}=require('../dist/src/nodes/CrossBackendRebalance.js');
  x.player.filters.setTimescale({speed:1.2});assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.player.filters.remove('timescale').setLowPass({smoothing:20});assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
  x.player.filters.remove('lowPass').setDistortion({sinScale:5});assert.equal(canCrossBackendRebalance(x.player,x.node,x.target),false);
});
test('destination modulation mismatch still triggers rollback',{timeout:5000},async t=>{
  const x=await staticFilterFixture(t);
  x.manager.options.node.autoRebalanceCrossBackendModulation=true;
  x.player.filters.setTremolo({frequency:2,depth:.5});
  x.target.rest.getPlayer=async()=>({...x.remote(),filters:x.wire(x.target,{...x.restored(),tremolo:{frequency:2,depth:.25}})});
  const done=x.finished();await crossCycles(x);
  assert.equal((await done).status,'failed');assert.equal(x.player.node,x.node);
  assert.equal(x.deletes(),0);assert.equal(x.targetDeletes(),1);
});
