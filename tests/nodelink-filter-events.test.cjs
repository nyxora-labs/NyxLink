const test=require('node:test');
const assert=require('node:assert/strict');
const {BackendDetector}=require('../dist');
const {projectFilterEvent}=require('../dist/src/backends/FilterEventProjection');
const {createPlayer,createTrack}=require('./helpers/player.cjs');

test('native nested NodeLink filter state projects bands, strips transitions and clears explicit disabled settings',()=>{
  const native={filters:{equalizer:{bands:[{band:1,gain:0.2}],transition:{durationMs:4000,curve:'sinusoidal'}},
    timescale:{speed:1.25,pitch:1,transition:{durationMs:100}},
    tremolo:{_disabled:true,transition:{durationMs:200}},volume:0.5,unknownFilter:{x:1}}};
  const out=projectFilterEvent(native);
  assert.deepEqual(out,{equalizer:[{band:1,gain:0.2}],timescale:{speed:1.25,pitch:1},tremolo:undefined,volume:0.5});
  out.equalizer[0].gain=0.8;assert.equal(native.filters.equalizer.bands[0].gain,0.2);
  assert.deepEqual(projectFilterEvent({equalizer:[{band:0,gain:-0.25}],rotation:{rotationHz:0.2}}),{equalizer:[{band:0,gain:-0.25}],rotation:{rotationHz:0.2}});
});

test('unknown/filter-instance keys and malformed values never become executable client state',()=>{
  const attack=JSON.parse('{"filters":{"__proto__":{"polluted":true},"toJSON":"bad","activeFilters":[],"player":{},"volume":200,"equalizer":{"bands":[{"band":15,"gain":0.2}]},"timescale":{"speed":-1},"echo":{"delay":"bad"},"pluginFilters":{"__proto__":{"polluted":true},"constructor":{},"example":{"enabled":true}}}}');
  assert.deepEqual(projectFilterEvent(attack),{pluginFilters:{example:{enabled:true}}});
  assert.equal(projectFilterEvent({filters:[]}),undefined);
  assert.deepEqual(projectFilterEvent({volume:null}),{volume:undefined});
  assert.equal({}.polluted,undefined);
});

test('real gateway dispatch preserves raw payload, local filter internals and replayable equalizer state',async t=>{
  const {node,player,manager}=createPlayer(t);
  node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
  player.filters.setTremolo({frequency:2,depth:0.5});
  let raw;let events=0;
  const a=manager.on('nodeRaw',(_node,payload)=>{raw=payload;});
  const b=manager.on('filtersUpdate',()=>{events++;});
  try{
    const filters=JSON.parse('{"filters":{"equalizer":{"bands":[{"band":1,"gain":0.2}],"transition":{"durationMs":4000}},"timescale":{"speed":1.25,"transition":{"durationMs":100}},"tremolo":{"_disabled":true},"toJSON":"invalid","activeFilters":[],"__proto__":{"polluted":true}}}');
    await node.message({data:JSON.stringify({op:'event',type:'FiltersChangedEvent',guildId:player.guildId,filters})});
    assert.equal(events,1);
    assert.equal(typeof player.filters.toJSON,'function');
    assert.deepEqual(player.filters.toPayload(),{equalizer:[{band:1,gain:0.2}],timescale:{speed:1.25}});
    assert.equal(player.filters.tremolo,undefined);
    assert.deepEqual(raw.filters,filters);
    assert.equal({}.polluted,undefined);
  }finally{a();b();}
});

test('invalid mixer and volume events do not mutate a player or emit false acknowledgements',async t=>{
  const {node,player,manager}=createPlayer(t);
  node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
  const track=createTrack('mix').toJSON();
  const initial=player.volume;let starts=0,ends=0,volumes=0;
  const a=manager.on('mixStart',()=>starts++);
  const b=manager.on('mixEnd',()=>ends++);
  const c=manager.on('playerChangedVolume',()=>volumes++);
  const emit=async(type,fields)=>node.message({data:JSON.stringify({op:'event',type,guildId:player.guildId,...fields})});
  try{
    await emit('MixStartedEvent',{mixId:'layer',track:{encoded:'bad'},volume:0.5});
    await emit('MixStartedEvent',{mixId:'layer',track,volume:2});
    await emit('MixEndedEvent',{mixId:'layer',reason:42});
    await emit('VolumeChangedEvent',{volume:-1});
    assert.equal(starts,0);assert.equal(ends,0);assert.equal(volumes,0);assert.equal(player.volume,initial);
    await emit('MixStartedEvent',{mixId:'layer',track,volume:0.5});
    await emit('MixEndedEvent',{mixId:'layer',reason:'finished'});
    await emit('VolumeChangedEvent',{volume:60});
    assert.equal(starts,1);assert.equal(ends,1);assert.equal(volumes,1);assert.equal(player.volume,60);
  }finally{a();b();c();}
});

test('unknown track end reason is raw-observable and cannot advance a queue',async t=>{
  const {node,player,manager,requests}=createPlayer(t);
  player.current=createTrack('current');player.playing=true;
  player.queue.add(createTrack('queued'));
  let ends=0;let raw;
  const a=manager.on('trackEnd',()=>ends++);
  const b=manager.on('nodeRaw',(_node,payload)=>{raw=payload;});
  try{
    await node.message({data:JSON.stringify({op:'event',type:'TrackEndEvent',guildId:player.guildId,track:player.current.toJSON(),reason:'futureReason'})});
    assert.equal(player.playing,true);assert.equal(player.queue.size,1);assert.equal(ends,0);
    assert.equal(raw.reason,'futureReason');assert.equal(requests.length,0);
  }finally{a();b();}
});

test('3.10 native effects and coordinates project without server-owned animation fields',()=>{
  const native={filters:{
    reverb:{roomSize:0.5,mix:0.2,alpha:1,transition:{durationMs:500}},
    flanger:{rate:0.4,mix:0.3},phonograph:{crackle:0.1,flutter:0.2},
    tesseract:{rotationHz:0.15},spatial:{x:0.1,y:0.2,z:0.3},
    compressor:{makeupGain:2},phaser:{delay:0.002},lowpass:{smoothing:20}
  }};
  assert.deepEqual(projectFilterEvent(native),{reverb:{roomSize:0.5,mix:0.2},
    flanger:{rate:0.4,mix:0.3},phonograph:{crackle:0.1,flutter:0.2},
    tesseract:{rotationHz:0.15},spatial:{x:0.1,y:0.2,z:0.3},
    compressor:{makeupGain:2},phaser:{delay:0.002},lowPass:{smoothing:20}});
  assert.deepEqual(projectFilterEvent({filters:{reverb:{_disabled:true},flanger:{rate:'wrong'},lowpass:null}}),
    {reverb:undefined,lowPass:undefined});
});

test('duplicate lowpass aliases do not replace or clear local intent',async t=>{
 const {node,player}=createPlayer(t);
 node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 player.filters.setLowPass({smoothing:10});
 const filters={filters:{lowPass:{_disabled:true},lowpass:{smoothing:20},timescale:{speed:1.1}}};
 assert.deepEqual(projectFilterEvent(filters),{timescale:{speed:1.1}});
 await node.message({data:JSON.stringify({op:'event',type:'FiltersChangedEvent',guildId:player.guildId,filters})});
 assert.equal(player.filters.lowPass.smoothing,10);
 assert.equal(player.filters.timescale.speed,1.1);
 await node.message({data:JSON.stringify({op:'event',type:'FiltersChangedEvent',guildId:player.guildId,filters:{filters:{lowpass:{smoothing:20}}}})});
 assert.equal(player.filters.lowPass.smoothing,20);
});

test('raw filter observers cannot overwrite newer local setter or direct property edits',async t=>{
 const {node,player,manager}=createPlayer(t);
 node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 const data=JSON.stringify({op:'event',type:'FiltersChangedEvent',guildId:player.guildId,filters:{filters:{lowpass:{smoothing:20}}}});
 let raw=0,updates=0;manager.on('filtersUpdate',()=>updates++);
 let detach=manager.on('nodeRaw',()=>{raw++;player.filters.setLowPass({smoothing:30});});
 await node.message({data});assert.equal(player.filters.lowPass.smoothing,30);assert.equal(updates,0);detach();
 detach=manager.on('nodeRaw',()=>{raw++;player.filters.lowPass.smoothing=40;});
 await node.message({data});assert.equal(player.filters.lowPass.smoothing,40);assert.equal(updates,0);detach();
 await node.message({data});assert.equal(player.filters.lowPass.smoothing,20);assert.equal(updates,1);assert.equal(raw,2);
});
test('a filter echo during and after a superseded write cannot overwrite a newer setter intent',async t=>{
 const {node,player,manager}=createPlayer(t);const {deferred}=require('./helpers/player.cjs');
 node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 const gate=deferred(),entered=deferred();let delayed=true;
 node.rest.updatePlayer=async(_guild,payload)=>{if(payload.filters&&delayed){delayed=false;entered.resolve();await gate.promise;}return payload;};
 let raw=0;const dispose=manager.on('nodeRaw',()=>raw++);
 const emit=value=>node.message({data:JSON.stringify({op:'event',type:'FiltersChangedEvent',guildId:player.guildId,filters:{filters:{lowpass:{smoothing:value}}}})});
 player.filters.setLowPass({smoothing:10});const pending=player.filters.apply();
 await entered.promise;player.filters.setLowPass({smoothing:30});
 await emit(10);assert.equal(player.filters.lowPass.smoothing,30);
 gate.resolve();await pending;await emit(10);assert.equal(player.filters.lowPass.smoothing,30);
 await player.filters.apply();await emit(35);assert.equal(player.filters.lowPass.smoothing,35);assert.equal(raw,3);dispose();
});
test('a filter request queued before a newer edit is fenced even when sent after that edit',async t=>{
 const {node,player}=createPlayer(t);const {deferred}=require('./helpers/player.cjs');
 node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 const gate=deferred(),entered=deferred();
 node.rest.updatePlayer=async(_guild,payload)=>{if(payload.position!==undefined){entered.resolve();await gate.promise;}return payload;};
 const blocker=player.updatePlayer({position:0});await entered.promise;
 player.filters.setLowPass({smoothing:10});const pending=player.filters.apply();
 player.filters.setLowPass({smoothing:30});gate.resolve();await blocker;await pending;
 await node.message({data:JSON.stringify({op:'event',type:'FiltersChangedEvent',guildId:player.guildId,filters:{filters:{lowpass:{smoothing:10}}}})});
 assert.equal(player.filters.lowPass.smoothing,30);
});
test('idle recovery protects remembered filters until a current owned settings write',async t=>{
 const {node,player}=createPlayer(t);player.voice.connect=async()=>{};
 node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 player.filters.setLowPass({smoothing:30});assert.equal(await player.restart(),true);
 const emit=value=>node.message({data:JSON.stringify({op:'event',type:'FiltersChangedEvent',guildId:player.guildId,filters:{filters:{lowpass:{smoothing:value}}}})});
 await emit(10);assert.equal(player.filters.lowPass.smoothing,30);
 await player.filters.apply();await emit(20);assert.equal(player.filters.lowPass.smoothing,20);
});
