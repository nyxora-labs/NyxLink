const test=require('node:test');
const assert=require('node:assert/strict');
const {NodeLinkAdapter,BackendDetector}=require('../dist');
const {createPlayer,deferred}=require('./helpers/player.cjs');
const {nativeAudioReconciliation}=require('../dist/src/players/NativeAudioReconciliation');

const sections=['trackStart','trackEnd','trackStop','seek','pause','resume'];
const fullFading=(enabled=false)=>({enabled,...Object.fromEntries(sections.map(k=>[k,{duration:0,curve:'linear',type:'volume'}]))});
const fullCrossfade=()=>({enabled:true,duration:5000,curve:'sinusoidal',mode:'preload',minBufferMs:250,bufferMs:0});
const adapter=(version='3.10.0')=>new NodeLinkAdapter(version,new Set(['nextTrack']));
const preferences={fading:{enabled:false},crossfade:{enabled:true},loudnessNormalizer:false,ducking:false};
const remote=()=>({fading:fullFading(),crossfade:fullCrossfade(),loudnessNormalizer:false,ducking:false,nextTrack:null,voice:{token:'never-return-voice'}});
const identity={isNodeLink:true,backend:adapter()};

test('released readback compares complete sanitized configurations, not runtime or missing fields',()=>{
 const report=nativeAudioReconciliation(identity,preferences,'read',remote());
 assert.deepEqual(report,{backend:'nodelink',version:'3.10.0',result:'read',controls:{fading:'match',crossfade:'match',loudnessNormalizer:'match',ducking:'unobservable',nextTrack:'unobservable'}});
 assert.equal(JSON.stringify(report).includes('never-return-voice'),false);
 const changed=remote();changed.fading.trackEnd.duration=40;changed.crossfade.bufferMs=50;changed.loudnessNormalizer=true;
 assert.deepEqual(nativeAudioReconciliation(identity,preferences,'read',changed).controls,
  {fading:'mismatch',crossfade:'mismatch',loudnessNormalizer:'mismatch',ducking:'unobservable',nextTrack:'unobservable'});
 const partial={fading:{enabled:false},crossfade:{enabled:true},loudnessNormalizer:null};
 assert.deepEqual(nativeAudioReconciliation(identity,preferences,'read',partial).controls,
  {fading:'unknown',crossfade:'unknown',loudnessNormalizer:'unknown',ducking:'unobservable',nextTrack:'unobservable'});
});

test('fading compares independent ducking parameters and never invents remote defaults',()=>{
 const desired={fading:{enabled:true,pause:{type:'scratch',curve:'wash',duration:120},ducking:{enabled:false}}};
 const actual=fullFading(true);actual.pause={type:'scratch',curve:'wash',duration:120};
 actual.ducking={enabled:false,duration:500,targetVolume:0.3,curve:'linear'};
 assert.equal(nativeAudioReconciliation(identity,desired,'read',{fading:actual}).controls.fading,'match');
 actual.ducking.targetVolume=0.4;
 assert.equal(nativeAudioReconciliation(identity,desired,'read',{fading:actual}).controls.fading,'mismatch');
 delete actual.ducking.curve;
 assert.equal(nativeAudioReconciliation(identity,desired,'read',{fading:actual}).controls.fading,'unknown');
});

async function setup(t){
 const ctx=createPlayer(t);
 ctx.node.isNodeLink=true;ctx.node.backend=adapter();ctx.node.sessionId='native-state-session';
 await ctx.player.setFading(preferences.fading);await ctx.player.setCrossfade(preferences.crossfade);
 await ctx.player.setLoudnessNormalizer(false);await ctx.player.updatePlayer({ducking:false});
 return ctx;
}
const row=(player,fields=remote())=>({guildId:player.guildId,volume:100,paused:false,track:null,state:{position:0},...fields});

test('inspection is read-only and does not promote matching data into write acknowledgement',async t=>{
 const {node,player,requests}=await setup(t);
 node.sessionId='replacement-session';
 assert.equal(player.getCrossfadeApplicationStatus(),'unconfirmed');
 let reads=0;node.rest.getPlayer=async()=>{reads++;return row(player);};
 const count=requests.length;
 const result=await player.inspectNativeAudioState();
 assert.equal(result.controls.crossfade,'match');assert.equal(reads,1);assert.equal(requests.length,count);
 assert.equal(player.getCrossfadeApplicationStatus(),'unconfirmed');
 assert.deepEqual(player.getNativeAudioPreferences(),preferences);
 node.rest.getPlayer=async()=>({...row(player),guildId:'999999999999999999'});
 assert.equal((await player.inspectNativeAudioState()).result,'invalid-response');
 node.rest.getPlayer=async()=>null;
 assert.equal((await player.inspectNativeAudioState()).result,'unavailable');
});

test('unverified releases and Lavalink do not receive native readback requests',async t=>{
 const {player,node}=await setup(t);
 let reads=0;node.rest.getPlayer=async()=>{reads++;return row(player);};
 node.backend=adapter('3.11.0');
 const unknown=await player.inspectNativeAudioState();
 assert.equal(unknown.result,'unverified');assert.equal(unknown.controls.crossfade,'unknown');
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}},{},new Set());
 const lava=await player.inspectNativeAudioState();
 assert.equal(lava.result,'unsupported');assert.ok(Object.values(lava.controls).every(v=>v==='unsupported'));assert.equal(reads,0);
});

test('inspection discards a response after session replacement or competing preference change',async t=>{
 const {player,node}=await setup(t);
 for(const change of [()=>{node.sessionId='different-session';},()=>{player.setAudioTrackId('new-default');}]){
   const entered=deferred(),release=deferred();node.rest.getPlayer=async()=>{entered.resolve();return release.promise;};
   const pending=player.inspectNativeAudioState();
   const rejected=assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
   await entered.promise;change();release.resolve(row(player));await rejected;
 }
});

test('inspection refuses a read while a player command is pending',async t=>{
 const {player,node}=await setup(t);
 const entered=deferred(),release=deferred();const original=node.rest.updatePlayer.bind(node.rest);
 node.rest.updatePlayer=async(...args)=>{entered.resolve();await release.promise;return original(...args);};
 const pending=player.setLoudnessNormalizer(true);
 await entered.promise;
 try {
   let reads=0;node.rest.getPlayer=async()=>{reads++;return row(player);};
   assert.equal((await player.inspectNativeAudioState()).result,'busy');assert.equal(reads,0);
 } finally {release.resolve();await pending;}
});
