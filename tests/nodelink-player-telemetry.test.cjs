'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {readNodeLinkPlayerTelemetry}=require('../dist/index.js');
const v=()=>({capturedAt:123,outputFrame:1024,sampleRate:48000,rms:[0.1,0.2],peak:[0.4,0.5],waveform:Array(32).fill(0.2),spectrum:[125,250,500,1000,2000,4000,8000,12000].map(hz=>({hz,magnitude:0.2}))});
const a=()=>({scope:'processed-output',capturedAt:123,outputWindowStartMs:0,outputWindowEndMs:4000,analyzedMs:4000,bpm:120,bpmConfidence:0.8,key:'A minor',keyConfidence:0.8,energy:0.4,estimatedLoudnessLufs:-18,peak:0.8,bands:{low:0.1,mid:0.2,high:0.3},vocalActivityEstimate:0.2,brightness:0.4,beatPositionsMs:[500,1000],onsetPositionsMs:[500],silenceRatio:0.1});
const p=()=>({requested_gain:1,applied_gain:0.8,average_applied_gain:0.9,max_gain_reduction_db:3,average_gain_reduction_db:1,average_gain_reduction_active_db:2,limiter_active_duration_ms:20});
test('optional independent snapshots are detached, never expose voice credentials',()=>{const raw={visualization:v(),musicAnalysis:a(),audioProcessing:p(),voice:{token:'secret'}};const result=readNodeLinkPlayerTelemetry(raw);assert.deepEqual(result,{visualization:raw.visualization,musicAnalysis:raw.musicAnalysis,audioProcessing:raw.audioProcessing});result.visualization.rms[0]=0;assert.equal(raw.visualization.rms[0],0.1);assert.equal(result.voice,undefined);});
test('legacy and invalid payloads produce no telemetry',()=>{assert.equal(readNodeLinkPlayerTelemetry(null),undefined);assert.equal(readNodeLinkPlayerTelemetry({guildId:'1'}),undefined);assert.equal(readNodeLinkPlayerTelemetry({visualization:{...v(),waveform:Array(33).fill(0)},musicAnalysis:{...a(),bpmConfidence:NaN},audioProcessing:{...p(),applied_gain:-1}}),undefined);});
test('rejects malformed optional fields independently',()=>{const result=readNodeLinkPlayerTelemetry({visualization:{...v(),spectrum:Array(8).fill({hz:100,magnitude:1})},musicAnalysis:{...a(),beatPositionsMs:[4001]},audioProcessing:p()});assert.deepEqual(result,{audioProcessing:p()});});
test('preserves null estimates and processed-output timing',()=>{const input={...a(),bpm:null,key:null};assert.deepEqual(readNodeLinkPlayerTelemetry({musicAnalysis:input}).musicAnalysis,input);});


test('rejects sparse numeric arrays without discarding a valid independent snapshot',()=>{
 const sparse=v();sparse.waveform=new Array(32);
 const analysis=a();analysis.beatPositionsMs=new Array(2);
 const result=readNodeLinkPlayerTelemetry({visualization:sparse,musicAnalysis:analysis,audioProcessing:p()});
 assert.deepEqual(result,{audioProcessing:p()});
});

test('native telemetry uses the existing player GET and observes only valid returned fields',async t=>{
 const {createPlayer}=require('./helpers/player.cjs');
 const {Rest,NodeLinkAdapter}=require('../dist');
 const {once}=require('node:events');const http=require('node:http');
 const {node,player}=createPlayer(t);
 node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());node.sessionId='telemetry-fixture';
 let calls=[],sample=v();
 const server=http.createServer((req,res)=>{
   calls.push([req.method,req.url]);
   res.setHeader('content-type','application/json');
   res.end(JSON.stringify({guildId:player.guildId,volume:80,paused:false,state:{position:0},track:null,visualization:sample,voice:{token:'fixture-secret'}}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 node.port=server.address().port;
 const rest=new Rest(node);
 assert.equal(node.backend.featureStatus('player:visualization'),'unknown');
 const result=await rest.getPlayerTelemetry(player.guildId);
 assert.deepEqual(result,{visualization:sample});
 assert.equal(result.voice,undefined);
 assert.deepEqual(calls,[['GET',`/v4/sessions/telemetry-fixture/players/${player.guildId}`]]);
 assert.deepEqual(node.backend.describeFeature('player:visualization'),{feature:'player:visualization',state:'available',evidence:'observed'});
 assert.equal(node.backend.featureStatus('player:music-analysis'),'unknown');
 sample=undefined;
 assert.equal(await rest.getPlayerTelemetry(player.guildId),undefined);
 assert.equal(node.backend.featureStatus('player:visualization'),'available');
});

test('telemetry on Lavalink is unavailable without sending an HTTP request',async t=>{
 const {createPlayer}=require('./helpers/player.cjs');
 const {BackendDetector}=require('../dist');
 const {node,player}=createPlayer(t);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'},isNodelink:false});
 let reads=0;node.rest.getPlayer=async()=>{reads++;return {visualization:v()};};
 assert.equal(node.backend.featureStatus('player:telemetry'),'unavailable');
 await assert.rejects(player.getAudioTelemetry(),{code:'FEATURE_UNAVAILABLE'});
 await assert.rejects(node.rest.getPlayerTelemetry(player.guildId),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(reads,0);
});

test('a late telemetry response from a replaced session cannot refine capabilities',async t=>{
 const {createPlayer,deferred}=require('./helpers/player.cjs');
 const {NodeLinkAdapter}=require('../dist');
 const {node,player}=createPlayer(t);
 node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());node.sessionId='initial';
 const entered=deferred(),gate=deferred();
 node.rest.getPlayer=async()=>{entered.resolve();return gate.promise;};
 const pending=node.rest.getPlayerTelemetry(player.guildId);
 const rejected=assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
 await entered.promise;node.sessionId='replacement';gate.resolve({visualization:v()});await rejected;
 assert.equal(node.backend.featureStatus('player:visualization'),'unknown');
});

test('player telemetry is detached and rejects a result belonging to the preceding track',async t=>{
 const {createPlayer,createTrack,deferred}=require('./helpers/player.cjs');
 const {NodeLinkAdapter}=require('../dist');
 const {node,player}=createPlayer(t);
 node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());
 player.current=createTrack('first');
 const sample=v();node.rest.getPlayer=async()=>({visualization:sample});
 const first=await player.getAudioTelemetry();first.visualization.rms[0]=0;
 assert.equal(sample.rms[0],0.1);
 const entered=deferred(),gate=deferred();
 node.rest.getPlayer=async()=>{entered.resolve();return gate.promise;};
 const pending=player.getAudioTelemetry();const rejected=assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
 await entered.promise;player.current=createTrack('replacement');gate.resolve({visualization:sample});await rejected;
});
