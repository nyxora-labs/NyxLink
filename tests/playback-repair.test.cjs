const test=require('node:test');
const assert=require('node:assert/strict');
const {NodeLinkAdapter,BackendDetector}=require('../dist');
const {createPlayer,createTrack,deferred}=require('./helpers/player.cjs');
const {playbackStateReconciliation}=require('../dist/src/players/PlaybackStateReconciliation');

const lava={isNodeLink:false,backend:BackendDetector.detect({version:{semver:'4.3.0'}},{},new Set())};
const nl={isNodeLink:true,backend:new NodeLinkAdapter('3.10.0',new Set(['nextTrack']))};
const local=()=>({track:{encoded:'opaque-encoding',identifier:'track-id',sourceName:'youtube',position:20000,length:180000,isSeekable:true,isStream:false},
 volume:65,paused:true,connected:true,channel:'223456789012345678',
 filters:{equalizer:[{band:2,gain:0.1}],timescale:{speed:1.2},lowPass:{smoothing:20}},native:{},suspended:false});
const raw=()=>({track:{encoded:'opaque-encoding',info:{identifier:'track-id',sourceName:'youtube',length:180000,isSeekable:true,isStream:false}},
 volume:65,paused:true,state:{connected:true,position:20500},voice:{channelId:'223456789012345678',token:'secret-value'},
 filters:{equalizer:[{band:2,gain:Math.fround(0.1)}],timescale:{speed:1.2,pitch:1,rate:1},lowPass:{smoothing:20},pluginFilters:{}}});

const {normalizePlaybackRepairOptions,planPlaybackRepair,verifyPlaybackRepair,validatePlaybackRepairPatch}=require('../dist/src/players/PlaybackRepair');
const selection={volume:true,paused:true,filters:true,loudnessNormalizer:true};
test('repair opts in to known differences on released Lavalink, never track, voice or seek',()=>{
 const state={...local(),playing:true};const wire=raw();wire.volume=10;wire.paused=false;wire.filters.timescale.speed=1;
 const before=playbackStateReconciliation(lava,state,'read',wire);
 const plan=planPlaybackRepair(lava,state,before,selection);
 assert.deepEqual(plan.patch,{volume:65,paused:true,filters:state.filters});
 assert.deepEqual(normalizePlaybackRepairOptions({volume:true,paused:false}),{volume:true});
 assert.deepEqual(normalizePlaybackRepairOptions({}),{});
 assert.throws(()=>normalizePlaybackRepairOptions({track:true}),TypeError);
 assert.throws(()=>validatePlaybackRepairPatch(lava,{position:10}),TypeError);
 assert.throws(()=>validatePlaybackRepairPatch(lava,{volume:10.5}),TypeError);
 assert.throws(()=>validatePlaybackRepairPatch(lava,{filters:{pluginFilters:{opaque:{}}}}),TypeError);
 validatePlaybackRepairPatch(lava,plan.patch);
 const after=playbackStateReconciliation(lava,state,'read',raw());
 const result=verifyPlaybackRepair(after,['volume','paused','filters'],plan.fields);
 assert.equal(result.volume,'confirmed');assert.equal(result.paused,'confirmed');assert.equal(result.filters,'confirmed');
});
test('unknown filters and mismatched identity never overwrite remote state',()=>{
 const state={...local(),playing:true};const wire=raw();wire.volume=10;wire.filters.timescale.speed=1;wire.filters.pluginFilters={opaque:{a:1}};
 let before=playbackStateReconciliation(lava,state,'read',wire);
 assert.deepEqual(planPlaybackRepair(lava,state,before,{filters:true,volume:true}).patch,{volume:65});
 wire.track.encoded='new-track';
 before=playbackStateReconciliation(lava,state,'read',wire);
 assert.deepEqual(planPlaybackRepair(lava,state,before,selection).patch,{});
 assert.equal(planPlaybackRepair(lava,state,before,selection).fields.volume,'unsafe');
});
test('NodeLink repair excludes shared filter replacement and permits observable normalization only',()=>{
 const state={...local(),playing:true,native:{loudnessNormalizer:true}};const wire=raw();wire.filters={filters:{timescale:{speed:1}}};wire.loudnessNormalizer=false;
 const before=playbackStateReconciliation(nl,state,'read',wire);
 const plan=planPlaybackRepair(nl,state,before,{filters:true,loudnessNormalizer:true});
 assert.equal(plan.fields.filters,'unsupported');assert.deepEqual(plan.patch,{loudnessNormalizer:true});
 assert.throws(()=>validatePlaybackRepairPatch(nl,{filters:{}}),TypeError);
 validatePlaybackRepairPatch(nl,plan.patch);
});
test('later mismatch cannot preserve an initially matched field as verified',()=>{
 const state={...local(),playing:true};const wire=raw();wire.volume=10;
 const plan=planPlaybackRepair(lava,state,playbackStateReconciliation(lava,state,'read',wire),{volume:true,paused:true});
 wire.volume=65;wire.paused=false;
 const result=verifyPlaybackRepair(playbackStateReconciliation(lava,state,'read',wire),['volume'],plan.fields);
 assert.equal(result.volume,'confirmed');assert.equal(result.paused,'not-confirmed');
});
function fixture(t){
 const ctx=createPlayer(t),{player,node}=ctx;
 node.isNodeLink=false;node.backend=lava.backend;node.sessionId='repair-session';
 const track=createTrack('repair');player.current=track;player.playing=true;player.paused=false;player.volume=65;player.connected=true;
 let remoteVolume=10,reads=0,patches=[];
 node.rest.getPlayer=async()=>{reads++;return {guildId:player.guildId,track:track.toJSON(),volume:remoteVolume,paused:false,state:{position:0,connected:true},voice:{channelId:player.voiceChannelId},filters:{}};};
 node.rest.repairPlaybackSettings=async(guild,patch,opts)=>{assert.ok(opts.authorize());opts.onDispatch();patches.push(structuredClone(patch));remoteVolume=patch.volume;return {guildId:guild,...patch};};
 return {...ctx,reads:()=>reads,patches};
}
test('explicit repair sends one minimal PATCH and verifies with a second GET',async t=>{
 const {player,reads,patches}=fixture(t);
 assert.equal((await player.repairPlaybackState({})).status,'no-op');assert.equal(reads(),0);
 const report=await player.repairPlaybackState({volume:true});
 assert.equal(report.status,'confirmed',JSON.stringify(report));assert.equal(report.fields.volume,'confirmed');
 assert.deepEqual(patches,[{volume:65}]);assert.equal(reads(),2);assert.equal(player.volume,65);
});
test('changed local intent cancels a pending read without repair',async t=>{
 const {player,node,patches}=fixture(t);const held=deferred(),entered=deferred(),get=node.rest.getPlayer;
 node.rest.getPlayer=async()=>{entered.resolve();await held.promise;return get();};
 const pending=player.repairPlaybackState({volume:true});await entered.promise;
 player.filters.setTimescale({speed:1.2});held.resolve();
 assert.equal((await pending).status,'cancelled');assert.equal(patches.length,0);
});
test('ambiguous dispatch is indeterminate and never retried or followed by a recovery write',async t=>{
 const {player,node,reads}=fixture(t);let writes=0;
 node.rest.repairPlaybackSettings=async(guild,patch,opts)=>{opts.onDispatch();writes++;throw new Error('lost response');};
 const report=await player.repairPlaybackState({volume:true});
 assert.equal(report.status,'indeterminate');assert.equal(report.fields.volume,'not-confirmed');
 assert.equal(writes,1);assert.equal(reads(),1);
});

function fadingWire(enabled,speed=100){
 const config={enabled};
 for(const name of ['trackStart','trackEnd','trackStop','seek','pause','resume']) config[name]={duration:name==='trackStart'?speed:0,curve:'linear',type:'volume'};
 return config;
}
test('repair supports canonical NodeLink fading without touching crossfade, ducking or reservations',()=>{
 const state={...local(),playing:true,native:{fading:{enabled:true,trackStart:{duration:500}}}};
 const wire=raw();wire.fading=fadingWire(false);wire.crossfade={enabled:true};wire.ducking=true;
 const before=playbackStateReconciliation(nl,state,'read',wire),plan=planPlaybackRepair(nl,state,before,{fading:true});
 assert.deepEqual(plan.patch,{fading:state.native.fading});
 validatePlaybackRepairPatch(nl,plan.patch);
 assert.throws(()=>validatePlaybackRepairPatch(lava,plan.patch),TypeError);
 assert.throws(()=>validatePlaybackRepairPatch(nl,{fading:{enabled:true,unknown:true}}),TypeError);
 assert.throws(()=>normalizePlaybackRepairOptions({crossfade:true}),TypeError);
 wire.fading={enabled:false};
 assert.deepEqual(planPlaybackRepair(nl,state,playbackStateReconciliation(nl,state,'read',wire),{fading:true}).patch,{});
 wire.fading=fadingWire(true,500);
 assert.equal(verifyPlaybackRepair(playbackStateReconciliation(nl,state,'read',wire),['fading'],plan.fields).fading,'confirmed');
});
test('native fading repair confirms the current-session application only after readback',async t=>{
 const {player,node}=fixture(t);node.isNodeLink=true;node.backend=nl.backend;
 await player.setFading({enabled:true,trackStart:{duration:500}});
 const getter=node.rest.getPlayer;let fading=fadingWire(false),patches=[];
 node.rest.getPlayer=async()=>({...await getter(),fading});
 node.rest.repairPlaybackSettings=async(guild,patch,opts)=>{
   assert.ok(opts.authorize());opts.onDispatch();
   assert.equal(player.getNativeAudioApplicationStatus('fading'),'unconfirmed');
   patches.push(structuredClone(patch));fading=fadingWire(true,500);
   return {guildId:guild,...patch};
 };
 const report=await player.repairPlaybackState({fading:true});
 assert.equal(report.status,'confirmed',JSON.stringify(report));assert.equal(report.fields.fading,'confirmed');
 assert.deepEqual(patches,[{fading:{enabled:true,trackStart:{duration:500}}}]);
 assert.equal(player.getNativeAudioApplicationStatus('fading'),'acknowledged');
});
test('strict transport dispatches once without 404 recovery or retry',async t=>{
 const {player,node}=fixture(t),rest=node.rest;
 const {Rest}=require('../dist');
 const repair=Rest.prototype.repairPlaybackSettings.bind(rest);
 let calls=0,dispatch=0;
 rest.request=async(url,options,timeout,retries)=>{
   calls++;assert.equal(options.method,'PATCH');assert.equal(timeout,2000);assert.equal(retries,0);
   assert.deepEqual(options.body,{volume:65});
   return {statusCode:404,data:{}};
 };
 await assert.rejects(()=>repair(player.guildId,{volume:65},{signal:new AbortController().signal,authorize:()=>true,onDispatch:()=>{dispatch++;}}));
 assert.equal(calls,1);assert.equal(dispatch,1);
});
