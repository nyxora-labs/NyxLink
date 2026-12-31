const test=require('node:test');
const assert=require('node:assert/strict');
const {NodeLinkAdapter}=require('../dist');
const {createPlayer,createTrack,deferred}=require('./helpers/player.cjs');
function setup(node){node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set(['nextTrack']));}
async function play(ctx,track){await ctx.player.play({track});const sent=ctx.requests.findLast(x=>x.payload.track?.encoded===track.encoded).payload.track;await ctx.node.handleTrackStart(ctx.player,{track:{...track.toJSON(),userData:sent.userData}});}
async function promote(ctx,track,wire){await ctx.node.handleTrackStart(ctx.player,{track:{...track.toJSON(),userData:structuredClone(wire.userData)}});}
test('consumed preload is not re-sent by the following ordinary play',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);ctx.player.setAutoPlay(false);
 await play(ctx,createTrack('main'));
 const next=createTrack('next');await ctx.player.setNextTrack(next);
 const wire=ctx.requests.at(-1).payload.nextTrack;
 assert.equal(ctx.player.getNextTrack().encoded,next.encoded);
 await promote(ctx,next,wire);
 assert.equal(ctx.player.getNextTrack(),undefined);
 await play(ctx,createTrack('later'));
 assert.equal(ctx.requests.findLast(x=>x.payload.track?.encoded==='encoded-later').payload.nextTrack,undefined);
});
test('early TrackStart cannot be resurrected by its late preload acknowledgement',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);await play(ctx,createTrack('main'));
 const entered=deferred(),release=deferred();const next=createTrack('early');
 ctx.node.rest.updatePlayer=async(_guild,payload)=>{entered.resolve(payload.nextTrack);await release.promise;return payload;};
 const updating=ctx.player.setNextTrack(next);
 const wire=await entered.promise;
 await promote(ctx,next,wire);release.resolve();await updating;
 assert.equal(ctx.player.current.encoded,next.encoded);assert.equal(ctx.player.getNextTrack(),undefined);
});
test('stop clears acknowledged nextTrack atomically',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);await play(ctx,createTrack('main'));
 const next=createTrack('next');await ctx.player.setNextTrack(next);
 await ctx.player.stop();
 assert.equal(ctx.requests.at(-1).payload.track.encoded,null);
 assert.equal(ctx.requests.at(-1).payload.nextTrack,null);
 assert.equal(ctx.player.getNextTrack(),undefined);
});
test('raw nextTrack updates share the same acknowledgement and consumption lifecycle',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);await play(ctx,createTrack('main'));
 const next=createTrack('raw');await ctx.player.updatePlayer({nextTrack:{encoded:next.encoded,userData:{custom:true}}});
 const copy=ctx.player.getNextTrack();copy.userData.custom=false;
 assert.equal(ctx.player.getNextTrack().userData.custom,true);
 await promote(ctx,next,ctx.requests.at(-1).payload.nextTrack);
 assert.equal(ctx.player.getNextTrack(),undefined);
});


test('manual preload resolves a foreign encoding on the destination and preserves history',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);await play(ctx,createTrack('manual-main'));
 const foreign=createTrack('foreign-next');foreign.backend='lavalink';
 const resolved={...foreign.toJSON(),encoded:'destination-next'};
 const lookups=[];ctx.node.rest.loadTracks=async query=>{lookups.push(query);return {loadType:'track',data:resolved};};
 const queued=createTrack('unrelated-queue-entry');ctx.player.queue.add(queued);
 await ctx.player.setNextTrack(foreign,{fixture:true});
 const wire=ctx.requests.at(-1).payload.nextTrack;
 assert.deepEqual(lookups,[foreign.uri]);
 assert.equal(wire.encoded,'destination-next');
 assert.equal(wire.userData.fixture,true);
 assert.equal(foreign.encoded,'encoded-foreign-next');
 await ctx.node.handleTrackStart(ctx.player,{track:{...resolved,userData:wire.userData}});
 assert.equal(ctx.player.current.encoded,'destination-next');
 assert.equal(ctx.player.current.backend,'nodelink');
 assert.equal(ctx.player.previous.at(-1).encoded,'encoded-manual-main');
 assert.deepEqual(ctx.player.queue.tracks,[queued]);
 assert.equal(ctx.player.getNextTrack(),undefined);
});

test('stop cancels a manual preload during resolution, before any PATCH',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);await play(ctx,createTrack('cancel-main'));
 const foreign=createTrack('cancel-preload');foreign.backend='lavalink';
 const entered=deferred();ctx.node.rest.loadTracks=async()=>{entered.resolve();return new Promise(()=>{});};
 const pending=ctx.player.setNextTrack(foreign);const rejected=assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
 await entered.promise;const stopped=ctx.player.stop();await rejected;await stopped;
 assert.equal(ctx.requests.some(r=>r.payload.nextTrack?.encoded===foreign.encoded),false);
 assert.equal(ctx.player.current,null);
});

test('manual preload rejects an acknowledgement from a replaced session',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);await play(ctx,createTrack('session-main'));
 const entered=deferred(),release=deferred();const next=createTrack('session-next');
 ctx.node.rest.updatePlayer=async(_g,payload)=>{entered.resolve(payload.nextTrack);await release.promise;return payload;};
 const pending=ctx.player.setNextTrack(next);const rejected=assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
 const wire=await entered.promise;ctx.node.sessionId='new-session';release.resolve();await rejected;
 assert.equal(ctx.player.getNextTrack(),undefined);
 await promote(ctx,next,wire);
 assert.equal(ctx.player.current.encoded,'encoded-session-main');
});

test('a preload acknowledged before session replacement cannot promote an old reservation',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);await play(ctx,createTrack('stale-main'));
 const next=createTrack('stale-next');await ctx.player.setNextTrack(next);
 const wire=ctx.requests.at(-1).payload.nextTrack;
 ctx.node.sessionId='replacement';
 assert.equal(ctx.player.getNextTrack(),undefined);
 await promote(ctx,next,wire);
 assert.equal(ctx.player.current.encoded,'encoded-stale-main');
});

test('manual Track preloads honor the disabled ytmusic source alias',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);ctx.manager.options.sources.disabledSources=['ytmusic'];
 const next=createTrack('disabled-next');next.sourceName='youtubemusic';next.backend='nodelink';
 await assert.rejects(ctx.player.setNextTrack(next),/disabled track source/i);
 assert.equal(ctx.requests.some(r=>r.payload.nextTrack),false);
});

test('manual preload sends selection, snapshots it detached, and accepts null override',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);
 ctx.player.setAudioTrackId('default.1');
 const next=createTrack('selected');
 await ctx.player.setNextTrack(next,{custom:true},'es.4');
 assert.equal(ctx.requests.at(-1).payload.nextTrack.audioTrackId,'es.4');
 const snapshot=ctx.player.getNextTrack();snapshot.audioTrackId='mutated';
 assert.equal(ctx.player.getNextTrack().audioTrackId,'es.4');
 await ctx.player.setNextTrack(next,undefined,null);
 assert.equal(ctx.requests.at(-1).payload.nextTrack.audioTrackId,null);
 await ctx.player.setNextTrack(next);
 assert.equal(ctx.requests.at(-1).payload.nextTrack.audioTrackId,'default.1');
 ctx.node.backend.recordFeature('audioTrackId','unavailable');
 await assert.rejects(ctx.player.setNextTrack(next,undefined,'es.4'),{code:'FEATURE_UNAVAILABLE'});
});


test('early preload promotion remembers its native language alias after restart',async t=>{
 const ctx=createPlayer(t);setup(ctx.node);ctx.player.voice.connect=async()=>{};
 await play(ctx,createTrack('current'));
 const next=createTrack('language'),entered=deferred(),release=deferred();
 const original=ctx.node.rest.updatePlayer.bind(ctx.node.rest);
 ctx.node.rest.updatePlayer=async(...args)=>{if(args[1].nextTrack?.encoded===next.encoded){entered.resolve(args[1].nextTrack);await release.promise;}return original(...args);};
 const updating=ctx.player.updatePlayer({nextTrack:{encoded:next.encoded,audioTrackId:'es.1',language:'en.2'}});
 const wire=await entered.promise;
 await promote(ctx,next,wire);release.resolve();await updating;
 const saved=await ctx.manager.database.get(`players.${ctx.player.guildId}.current`);
 assert.deepEqual(saved.audioTrackSelection,{id:'en.2'});
 ctx.player.setAudioTrackId('future.1');ctx.player.set('lastState',undefined);
 assert.equal(await ctx.player.restart(),true);
 assert.equal(ctx.requests.findLast(x=>x.payload.track?.encoded===next.encoded).payload.track.audioTrackId,'en.2');
});
