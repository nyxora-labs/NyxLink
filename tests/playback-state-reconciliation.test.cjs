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

test('Lavalink compares same-session track, paused position, voice and shared filter state without returning identifiers',()=>{
 const report=playbackStateReconciliation(lava,local(),'read',raw());
 assert.deepEqual(report.playback,{track:'match',volume:'match',paused:'match',position:'match',voiceConnection:'match',voiceChannel:'match'});
 assert.equal(report.filters.status,'match');assert.equal(report.nativeAudio.result,'unsupported');
 for(const secret of ['opaque-encoding','track-id','secret-value','223456789012345678']) assert.equal(JSON.stringify(report).includes(secret),false);
 const changed=raw();changed.state.position=24000;changed.volume=80;changed.filters.lowPass.smoothing=30;
 const difference=playbackStateReconciliation(lava,local(),'read',changed);
 assert.equal(difference.playback.position,'mismatch');assert.equal(difference.playback.volume,'mismatch');assert.equal(difference.filters.controls.lowPass,'mismatch');
 changed.track.encoded='different';assert.equal(playbackStateReconciliation(lava,local(),'read',changed).playback.position,'not-applicable');
});

test('NodeLink nested filters preserve uncertainty about animation, opaque plugins and scalar volume',()=>{
 const state=local();state.filters.volume=0.5;
 const wire=raw();wire.filters={filters:{equalizer:{bands:[{band:2,gain:0.1}],transition:{durationMs:1000}},timescale:{speed:1.2},
 lowPass:{smoothing:20},volume:{},echo:{delay:10}}};
 wire.crossfade={enabled:true,duration:5000,curve:'sinusoidal',mode:'preload',minBufferMs:250,bufferMs:0};
 state.native.crossfade={enabled:true};
 const report=playbackStateReconciliation(nl,state,'read',wire);
 assert.equal(report.filters.controls.equalizer,'unknown');assert.equal(report.filters.controls.volume,'unknown');
 assert.equal(report.filters.controls.timescale,'match');assert.equal(report.filters.controls.lowPass,'match');
 assert.equal(report.filters.status,'unknown');assert.equal(report.filters.unverified,true);assert.equal(report.nativeAudio.controls.crossfade,'match');
 wire.filters.filters.equalizer={_disabled:true};
 assert.equal(playbackStateReconciliation(nl,state,'read',wire).filters.controls.equalizer,'unknown');
});

test('missing remote state is unknown; active position is not compared and absent fields are not fabricated',()=>{
 const state=local();state.paused=false;const wire=raw();wire.paused=false;wire.state.position=100000;delete wire.voice.channelId;delete wire.filters;
 const report=playbackStateReconciliation(lava,state,'read',wire);
 assert.equal(report.playback.position,'not-applicable');assert.equal(report.playback.voiceChannel,'unknown');assert.equal(report.filters.status,'unknown');
 delete wire.track;
 const unknown=playbackStateReconciliation(lava,state,'read',wire);
 assert.equal(unknown.playback.track,'unknown');assert.equal(unknown.playback.position,'unknown');
});

test('one explicit inspection reads common and native fields together and never writes',async t=>{
 const {player,node,requests}=createPlayer(t);node.isNodeLink=true;node.backend=nl.backend;node.sessionId='inspection-session';
 await player.setCrossfade({enabled:true});player.filters.setTimescale({speed:1.2});
 const track=createTrack('inspect');player.current=track;player.paused=true;track.position=20000;player.connected=true;
 let reads=0;
 node.rest.getPlayer=async()=>{reads++;return {guildId:player.guildId,track:track.toJSON(),paused:true,volume:player.volume,state:{position:20500,connected:true},voice:{channelId:player.voiceChannelId},filters:{filters:{timescale:{speed:1.2}}},crossfade:{enabled:true,duration:5000,curve:'sinusoidal',mode:'preload',minBufferMs:250,bufferMs:0}};};
 const count=requests.length,report=await player.inspectPlaybackState();
 assert.equal(reads,1);assert.equal(requests.length,count);assert.equal(report.playback.track,'match');assert.equal(report.playback.position,'match');
 assert.equal(report.filters.status,'match');assert.equal(report.nativeAudio.controls.crossfade,'match');
 node.backend=new NodeLinkAdapter('3.11.0',new Set());
 assert.equal((await player.inspectPlaybackState()).result,'unverified');assert.equal(reads,1);
});

test('direct filter changes cancel pending observations but normal active positional progress does not',async t=>{
 const {player,node}=createPlayer(t);node.backend=lava.backend;node.sessionId='inspection-session';
 const track=createTrack('progress');player.current=track;player.playing=true;track.position=1000;
 const row=()=>({guildId:player.guildId,track:track.toJSON(),volume:player.volume,paused:false,state:{position:10000},filters:{}});
 let entered=deferred(),release=deferred();node.rest.getPlayer=async()=>{entered.resolve();return release.promise;};
 let pending=player.inspectPlaybackState();await entered.promise;track.position=4000;release.resolve(row());
 assert.equal((await pending).playback.position,'not-applicable');
 entered=deferred();release=deferred();pending=player.inspectPlaybackState();
 const rejected=assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
 await entered.promise;player.filters.setTimescale({speed:1.3});release.resolve(row());await rejected;
});

test('incomplete or malformed track identity and negative position never report false drift',()=>{
 for(const backend of [lava,nl]){
  for(const invalid of [
   {info:{identifier:'track-id',sourceName:'youtube'}},
   {encoded:'opaque-encoding',info:{}},
   {encoded:'',info:{identifier:'track-id',sourceName:'youtube'}},
   {encoded:'opaque-encoding',info:{identifier:42,sourceName:'youtube'}},
   {encoded:'opaque-encoding',info:{identifier:'track-id',sourceName:' '}}
  ]){
   const wire=raw();wire.track=invalid;
   for(const state of [local(),{...local(),track:null}]){
    const report=playbackStateReconciliation(backend,state,'read',wire);
    assert.equal(report.playback.track,'unknown');
    assert.equal(report.playback.position,'unknown');
   }
  }
  const wire=raw();wire.state.position=-1;
  assert.equal(playbackStateReconciliation(backend,local(),'read',wire).playback.position,'unknown');
  const brokenLocal=local();brokenLocal.track.identifier='';
  assert.equal(playbackStateReconciliation(backend,brokenLocal,'read',raw()).playback.track,'unknown');
  assert.equal(playbackStateReconciliation(backend,{...local(),track:null},'read',raw()).playback.track,'mismatch');
  wire.track=null;
  assert.equal(playbackStateReconciliation(backend,local(),'read',wire).playback.track,'mismatch');
  assert.equal(playbackStateReconciliation(backend,{...local(),track:null},'read',wire).playback.track,'match');
 }
});

test('NodeLink lowpass alias is read without mutation and duplicate aliases remain unknown',()=>{
 const state=local();const wire=raw();
 wire.filters={filters:{equalizer:{bands:[{band:2,gain:0.1}]},timescale:{speed:1.2},lowpass:{smoothing:20}}};
 const before=structuredClone(wire);
 const read=()=>playbackStateReconciliation(nl,state,'read',wire).filters;
 assert.equal(read().controls.lowPass,'match');assert.equal(read().status,'match');assert.equal(read().unverified,false);
 assert.deepEqual(wire,before);
 wire.filters.filters.lowpass.smoothing=25;
 assert.equal(read().controls.lowPass,'mismatch');
 wire.filters.filters.lowPass={smoothing:20};
 assert.equal(read().controls.lowPass,'unknown');assert.equal(read().status,'unknown');assert.equal(read().unverified,true);
 wire.filters.filters.lowPass={_disabled:true};
 assert.equal(read().controls.lowPass,'unknown');
 delete wire.filters.filters.lowPass;
 wire.filters.filters.lowpass={smoothing:20,transition:{durationMs:500}};
 assert.equal(read().controls.lowPass,'unknown');
 const lavaWire=raw();delete lavaWire.filters.lowPass;lavaWire.filters.lowpass={smoothing:20};
 assert.notEqual(playbackStateReconciliation(lava,state,'read',lavaWire).filters.controls.lowPass,'match');
});

test('the ten released NodeLink-native controls compare explicit stored settings without changing shared-filter safety',()=>{
 const state=local(),wire=raw();
 const settings={echo:{delay:10,mix:0.2},chorus:{rate:1},compressor:{makeupGain:2},highpass:{smoothing:5},
  phaser:{delay:0.001},spatial:{x:0.1,y:0.2,z:0.3},reverb:{roomSize:0.5},flanger:{mix:0.2},phonograph:{drive:0.2},tesseract:{rotationHz:0.2}};
 Object.assign(state.filters,structuredClone(settings));
 wire.filters={filters:{equalizer:{bands:[{band:2,gain:0.1}]},timescale:{speed:1.2},lowpass:{smoothing:20},...structuredClone(settings)}};
 const read=()=>playbackStateReconciliation(nl,state,'read',wire).filters;
 const snapshot=structuredClone(wire);
 const report=read();assert.deepEqual(Object.keys(report.nativeControls).sort(),Object.keys(settings).sort());
 assert.ok(Object.values(report.nativeControls).every(status=>status==='match'));
 assert.equal(report.unverified,true);assert.equal(report.status,'unknown');
 assert.deepEqual(wire,snapshot);
 wire.filters.filters.echo.delay=11;assert.equal(read().nativeControls.echo,'mismatch');
 wire.filters.filters.echo={delay:10};assert.equal(read().nativeControls.echo,'unknown');
 wire.filters.filters.echo={delay:10,mix:0.2,transition:{durationMs:100}};assert.equal(read().nativeControls.echo,'unknown');
 wire.filters.filters.echo={delay:10,mix:0.2,alpha:1};assert.equal(read().nativeControls.echo,'unknown');
 wire.filters.filters.echo={_disabled:true};assert.equal(read().nativeControls.echo,'unknown');
 wire.filters.filters.echo={delay:NaN,mix:0.2};assert.equal(read().nativeControls.echo,'unknown');
 wire.filters.filters.echo={};assert.equal(read().nativeControls.echo,'unknown');
 delete wire.filters.filters.echo;assert.equal(read().nativeControls.echo,'mismatch');
 delete state.filters.echo;assert.equal(read().nativeControls.echo,'match');
 wire.filters.filters.highPass={smoothing:5};assert.equal(read().nativeControls.highpass,'unknown');
 assert.ok(Object.values(playbackStateReconciliation(lava,state,'read',raw()).filters.nativeControls).every(status=>status==='not-applicable'));
 assert.ok(Object.values(playbackStateReconciliation(nl,state,'unavailable').filters.nativeControls).every(status=>status==='unknown'));
 const unknown={isNodeLink:true,backend:new NodeLinkAdapter('3.11.0',new Set())};
 assert.ok(Object.values(playbackStateReconciliation(unknown,state,'read',wire).filters.nativeControls).every(status=>status==='unknown'));
});
test('unavailable native filter capability does not become positive readback evidence',()=>{
 const backend=new NodeLinkAdapter('3.10.0',new Set());
 backend.recordFeature('filter:echo','unavailable');
 const node={isNodeLink:true,backend},state=local(),wire=raw();
 wire.filters={filters:{}};
 assert.equal(playbackStateReconciliation(node,state,'read',wire).filters.nativeControls.echo,'not-applicable');
 wire.filters.filters.echo={delay:10};
 assert.equal(playbackStateReconciliation(node,state,'read',wire).filters.nativeControls.echo,'unknown');
});

test('released NodeLink exposes transition metadata for all nineteen processors without inferring animation progress',()=>{
 const state=local(),wire=raw();
 wire.filters={filters:{
  equalizer:{bands:[{band:2,gain:0.1}],transition:{durationMs:500,curve:'sinusoidal'}},
  lowpass:{smoothing:20,transition:{durationMs:0}},
  echo:{delay:10,transition:{durationMs:100,curve:'linear'}},
  reverb:{_disabled:true,transition:{durationMs:400,curve:'exponential'}},
  flanger:{_disabled:true},tremolo:{frequency:2,depth:0.5},
  phaser:{transition:{durationMs:-1}},spatial:{transition:{durationMs:100,curve:'bad'}},
  tesseract:{transition:{durationMs:10,progress:0.5}},phonograph:{_disabled:'true'}
 }};
 const report=()=>playbackStateReconciliation(nl,state,'read',wire).filters;
 const r=report(),observed=r.transitions;
 assert.equal(Object.keys(observed).length,19);
 assert.deepEqual(observed.equalizer,{state:'stored',transition:{durationMs:500,curve:'sinusoidal'}});
 assert.deepEqual(observed.lowPass,{state:'stored',transition:{durationMs:0}});
 assert.deepEqual(observed.reverb,{state:'removal-marker',transition:{durationMs:400,curve:'exponential'}});
 assert.deepEqual(observed.flanger,{state:'removal-marker'});
 assert.deepEqual(observed.tremolo,{state:'none'});assert.deepEqual(observed.chorus,{state:'none'});
 for(const key of ['phaser','spatial','tesseract','phonograph'])assert.deepEqual(observed[key],{state:'unknown'});
 assert.equal(r.controls.equalizer,'unknown');assert.equal(r.nativeControls.echo,'unknown');assert.equal(r.unverified,true);
 observed.echo.transition.durationMs=123;
 assert.equal(wire.filters.filters.echo.transition.durationMs,100);
 wire.filters.filters.lowPass={smoothing:20};assert.deepEqual(report().transitions.lowPass,{state:'unknown'});
 delete wire.filters.filters.lowPass;
 wire.filters.filters.echo=null;assert.deepEqual(report().transitions.echo,{state:'unknown'});
 assert.ok(Object.values(playbackStateReconciliation(lava,state,'read',raw()).filters.transitions).every(v=>v.state==='not-applicable'));
 assert.ok(Object.values(playbackStateReconciliation(nl,state,'unavailable').filters.transitions).every(v=>v.state==='unknown'));
 const unsupported={isNodeLink:true,backend:new NodeLinkAdapter('3.11.0',new Set())};
 assert.ok(Object.values(playbackStateReconciliation(unsupported,state,'read',wire).filters.transitions).every(v=>v.state==='unknown'));
});
test('explicitly unavailable transition capability does not report stored metadata as evidence',()=>{
 const backend=new NodeLinkAdapter('3.10.0',new Set());backend.recordFeature('filter:transition','unavailable');
 const state=local(),wire=raw();wire.filters={filters:{echo:{transition:{durationMs:300}}}};
 const map=playbackStateReconciliation({isNodeLink:true,backend},state,'read',wire).filters.transitions;
 assert.deepEqual(map.echo,{state:'unknown'});assert.deepEqual(map.chorus,{state:'not-applicable'});
});
