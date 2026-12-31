const test = require('node:test');
const assert = require('node:assert/strict');
const { Node, Player } = require('../dist');
const { createPlayer, createTrack, deferred } = require('./helpers/player.cjs');
const { Rest } = require('../dist');
const { NodeState } = require('../dist/src/typings/types.js');

function targetNode(manager) {
  const node = new Node(manager, { identifier: 'target', host: '127.0.0.2', port: 2333, password: 'test' });
  node.connected = true;
  node.state = NodeState.READY;
  return node;
}

test('transferNode reports false and emits no success when restart returns false', async t => {
  const { manager, player } = createPlayer(t);
  player.restart = async () => false;
  const switched = [];
  manager.on('playerSwitchedNode', (...args) => switched.push(args));
  assert.equal(await player.transferNode(targetNode(manager)), false);
  assert.equal(switched.length, 0);
});

test('restart reports false and emits no resumed event if queued playback fails', async t => {
  const { manager, node, player } = createPlayer(t);
  player.voice.connect = async () => {};
  player.queue.add(createTrack('queued'));
  node.rest.updatePlayer = async () => { throw new Error('play rejected'); };
  const resumed = [];
  manager.on('playerResumed', (...args) => resumed.push(args));
  assert.equal(await player.restart(), false);
  assert.equal(resumed.length, 0);
});

test('a successful transfer restores track position, pause and volume without duplicating the queue', async t => {
  const { manager, player } = createPlayer(t);
  const target = targetNode(manager);
  const updates = [];
  target.rest.updatePlayer = async (_guild, payload) => { updates.push(payload); return payload; };
  player.voice.connect = async () => {};
  player.current = createTrack('current');
  player.current.position = 45000;
  player.set('lastState', { position: 45000, connected: true });
  player.volume = 60;
  player.paused = true;
  player.playing = true;
  const queued = createTrack('queued');
  player.queue.add(queued);
  assert.equal(await player.transferNode(target), true);
  assert.equal(player.node, target);
  assert.deepEqual(player.queue.tracks, [queued]);
  assert.ok(updates[0].voice);
  const playback = updates.find(update => update.track);
  assert.equal(playback.track.encoded, player.current.encoded);
  assert.equal(playback.position, 45000);
  assert.equal(playback.paused, true);
  assert.equal(playback.volume, 60);
});

test('stuck recovery emits failed rather than success when softRestart returns false', async t => {
  const { manager, player } = createPlayer(t);
  player.current = createTrack('stream');
  player.current.isSeekable = false;
  player.softRestart = async () => false;
  const results = [];
  manager.on('playerRecoverySuccess', () => results.push('success'));
  manager.on('playerRecoveryFailed', () => results.push('failed'));
  await player.recoverFromStuck();
  assert.deepEqual(results, ['failed']);
});

test('setVolumeAsync commits volume after acknowledgement and rejects failed updates', async t => {
  const { node, player } = createPlayer(t);
  const response = deferred();
  node.rest.updatePlayer = () => response.promise;
  const pending = player.setVolumeAsync(70);
  assert.equal(player.volume, 100);
  response.resolve({ volume: 70 });
  assert.equal(await pending, player);
  assert.equal(player.volume, 70);
  node.rest.updatePlayer = async () => { throw new Error('volume rejected'); };
  await assert.rejects(player.setVolumeAsync(20), /volume rejected/);
  assert.equal(player.volume, 70);
});

test('chainable setVolume surfaces async failures through playerVolumeError', async t => {
  const { manager, node, player } = createPlayer(t);
  node.rest.updatePlayer = async () => { throw new Error('volume rejected'); };
  const failure = new Promise(resolve => manager.on('playerVolumeError', (...args) => resolve(args)));
  assert.equal(player.setVolume(40), player);
  assert.equal(player.volume, 40);
  const [failedPlayer, error, volume] = await failure;
  assert.equal(failedPlayer, player);
  assert.match(error.message, /volume rejected/);
  assert.equal(volume, 40);
});

test('partial node failover reports only moved players and cleans up only failures', async t => {
  const { manager, node, player } = createPlayer(t);
  const target = targetNode(manager);
  manager.nodes.nodes.set(target.identifier, target);
  manager.options.node.autoMovePlayers = true;
  const failed = new Player(manager, node, { guildId: '323456789012345678', voiceChannelId: player.voiceChannelId });
  failed.stopHealthCheck();
  manager.players.players.set(failed.guildId, failed);
  player.transferNode = async () => { player.node = target; return true; };
  failed.transferNode = async () => false;
  const destroyed = [];
  player.destroy = async () => { destroyed.push(player); };
  failed.destroy = async () => { destroyed.push(failed); };
  const moved = [];
  manager.on('playersMoved', players => moved.push(...players));
  node.reconnectAttempts = node.retryAmount;
  await node.close({ code: 1006, reason: 'test' });
  assert.deepEqual(moved, [player]);
  assert.deepEqual(destroyed, [failed]);
});

test('transferNode accepts a configured node identifier', async t => {
  const { manager, player } = createPlayer(t);
  const target = targetNode(manager);
  manager.nodes.nodes.set(target.identifier, target);
  player.restart = async () => true;
  assert.equal(await player.transferNode(target.identifier), true);
  assert.equal(player.node, target);
});

test('softRestart cannot adopt a newer user play while its stop request is pending', async t => {
  const { node, player } = createPlayer(t);
  const original = createTrack('old');
  const replacement = createTrack('new');
  player.current = original;
  player.playing = true;
  const started = deferred();
  const release = deferred();
  let delayed = false;
  node.rest.updatePlayer = async (_guild, payload) => {
    if (!delayed && payload.track?.encoded === null) {
      delayed = true;
      started.resolve();
      await release.promise;
    }
    return payload;
  };
  const recovery = player.softRestart('test');
  await started.promise;
  const explicit = player.play({ track: replacement });
  release.resolve();
  await explicit;
  assert.equal(await recovery, false);
  assert.equal(player.current, replacement);
  assert.equal(player.queue.size, 0);
});

test('REST recovery cancellation never destroys newer playback', async t => {
  const { node, player } = createPlayer(t);
  player.current = createTrack('old');
  const started = deferred();
  const release = deferred();
  node.rest.updatePlayer = async (_guild, payload) => {
    if (payload.track?.encoded === null) { started.resolve(); await release.promise; }
    return payload;
  };
  const rest = new Rest(node);
  const recovering = rest.triggerPlayerRecovery(player);
  await started.promise;
  const replacement = createTrack('new');
  const playing = player.play({ track: replacement });
  release.resolve();
  await playing;
  await recovering;
  assert.equal(player.destroyed, false);
  assert.equal(player.current, replacement);
});

test('a stale restart connection failure cannot destroy a newer user stop', async t => {
  const { player } = createPlayer(t);
  const response = deferred();
  player.voice.connect = () => response.promise;
  const restarting = player.restart();
  await player.stop();
  response.reject(new Error('old connection failed'));
  assert.equal(await restarting, false);
  assert.equal(player.destroyed, false);
});

test('an older async volume acknowledgement does not overwrite a newer chainable volume', async t => {
  const { player, requests } = createPlayer(t);
  const older = player.setVolumeAsync(20);
  player.setVolume(40);
  await older;
  await player.updatePlayer({ position: 0 });
  assert.deepEqual(requests.filter(r => r.payload.volume != null).map(r => r.payload.volume), [20, 40]);
  assert.equal(player.volume, 40);
  await player.play({ track: createTrack('requested') });
  assert.equal(requests.at(-1).payload.volume, 40);
});

for (const outcome of ['connected','failed']) {
  test(`restart cannot restore or destroy a player after session replacement: ${outcome}`,async t=>{
    const {node,player,manager,requests}=createPlayer(t);
    node.sessionId='old-session';
    player.current=createTrack('current');
    const gate=deferred(), entered=deferred();
    player.voice.connect=()=>{entered.resolve();return gate.promise;};
    let resumed=0;
    manager.on('playerResumed',()=>resumed++);
    const pending=player.restart();
    await entered.promise;
    node.sessionId='new-session';
    if(outcome==='connected') gate.resolve();else gate.reject(new Error('old voice failure'));
    assert.equal(await pending,false);
    assert.equal(player.destroyed,false);
    assert.equal(resumed,0);
    assert.equal(requests.length,0);
  });
}

test('restart cannot send an old track after its voice acknowledgement crosses sessions',async t=>{
  const {node,player,manager}=createPlayer(t);
  node.sessionId='old-session';
  player.current=createTrack('current');
  player.voice.connect=async()=>{};
  const entered=deferred(),gate=deferred(),updates=[];
  node.rest.updatePlayer=async(_guild,payload)=>{
    updates.push(payload);
    if(payload.voice){entered.resolve();await gate.promise;}
    return payload;
  };
  let resumed=0;manager.on('playerResumed',()=>resumed++);
  const pending=player.restart();
  await entered.promise;
  node.sessionId='new-session';gate.resolve();
  assert.equal(await pending,false);
  assert.equal(updates.length,1);
  assert.equal(resumed,0);
});


test('restart retains per-play audio selection rather than changed future defaults', async t => {
  const { player, node, requests } = createPlayer(t);
  node.isNodeLink = true;
  node.backend = new (require('../dist').NodeLinkAdapter)('3.10.0', new Set(['audioTrackId']));
  player.voice.connect = async () => {};
  player.setAudioTrackId('default.1');
  assert.equal(await player.play({track:createTrack('selection'),audioTrackId:'es.4'}),true);
  player.setAudioTrackId('default.2');
  assert.equal(await player.restart(),true);
  assert.equal(requests.findLast(r=>typeof r.payload.track?.encoded==='string').payload.track.audioTrackId,'es.4');
  assert.equal(await player.play({track:createTrack('future')}),true);
  assert.equal(requests.findLast(r=>typeof r.payload.track?.encoded==='string').payload.track.audioTrackId,'default.2');
});

test('soft restart retains absent selection even after a new default is configured', async t => {
  const { player, node, requests } = createPlayer(t);
  node.isNodeLink = true;
  node.backend = new (require('../dist').NodeLinkAdapter)('3.10.0', new Set(['audioTrackId']));
  player.voice.connect = async () => {};
  assert.equal(await player.play({track:createTrack('no-selection')}),true);
  player.setAudioTrackId('future.1');
  assert.equal(await player.softRestart('fixture'),true);
  assert.equal(requests.findLast(r=>typeof r.payload.track?.encoded==='string').payload.track.audioTrackId,undefined);
});


test('an acknowledged selection is stored and restored by a reconstructed player',async t=>{
  const {manager,player,node,requests}=createPlayer(t);
  node.isNodeLink=true;node.backend=new (require('../dist').NodeLinkAdapter)('3.10.0',new Set(['audioTrackId']));
  assert.equal(await player.play({track:createTrack('persisted-selection'),audioTrackId:'es.4'}),true);
  const key=`players.${player.guildId}`;
  await player.updateData('guildId',player.guildId);
  await player.updateData('voiceChannelId',player.voiceChannelId);
  await player.updateData('node',node.identifier);
  const stored=await manager.database.exportPlayer(player.guildId);
  assert.deepEqual(stored.data.current.audioTrackSelection,{id:'es.4'});
  assert.equal(stored.data.current.userData.audioTrackSelection,undefined);
  const snapshot=await player.exportSnapshot();
  assert.deepEqual(snapshot.data.current.audioTrackSelection,{id:'es.4'});
  // Reconstruct from storage with a fresh player/attempt, not the previous in-memory attempt.
  manager.players.players.delete(player.guildId);player.stopHealthCheck();
  const restored=new Player(manager,node,stored.data);
  manager.players.players.set(restored.guildId,restored);restored.stopHealthCheck();
  restored.voice.sessionId='test-session';restored.voice.token='test-voice-token';restored.voice.endpoint='test.invalid';
  restored.voice.connect=async()=>{};restored.setAudioTrackId('future.2');
  const started=await restored.restart();
  assert.equal(started,true);
  assert.equal(requests.findLast(r=>r.payload.track?.encoded==='encoded-persisted-selection').payload.track.audioTrackId,'es.4');
  assert.deepEqual((await manager.database.get(key)).current.audioTrackSelection,{id:'es.4'});
});

test('a rejected explicit play does not replace the stored active audio selection',async t=>{
  const {manager,player,node}=createPlayer(t);
  node.isNodeLink=true;node.backend=new (require('../dist').NodeLinkAdapter)('3.10.0',new Set(['audioTrackId']));
  assert.equal(await player.play({track:createTrack('accepted'),audioTrackId:'es.4'}),true);
  node.rest.updatePlayer=async()=>{throw new Error('fixture rejected');};
  assert.equal(await player.play({track:createTrack('rejected'),audioTrackId:'fr.2'}),false);
  const saved=await manager.database.get(`players.${player.guildId}.current`);
  assert.equal(saved.encoded,'encoded-accepted');
  assert.deepEqual(saved.audioTrackSelection,{id:'es.4'});
  assert.deepEqual((await player.exportSnapshot()).data.current.audioTrackSelection,{id:'es.4'});
});


test('restart returns false when the track restoration acknowledgement crosses sessions',async t=>{
  const {node,player,manager}=createPlayer(t);
  node.sessionId='old-session';
  player.current=createTrack('restore-current');
  player.voice.connect=async()=>{};
  const entered=deferred(),gate=deferred(),updates=[];
  node.rest.updatePlayer=async(_guild,payload)=>{
    updates.push(payload);
    if(payload.track){entered.resolve();await gate.promise;}
    return payload;
  };
  let resumed=0;manager.on('playerResumed',()=>resumed++);
  const pending=player.restart();
  await entered.promise;
  node.sessionId='new-session';gate.resolve();
  assert.equal(await pending,false);
  assert.equal(updates.length,2);
  assert.equal(resumed,0);
  assert.equal(player.destroyed,false);
});

test('restart still propagates a genuine voice PATCH error in an unchanged session',async t=>{
  const {node,player}=createPlayer(t);
  node.sessionId='live-session';
  player.current=createTrack('restore-current');
  player.voice.connect=async()=>{};
  node.rest.updatePlayer=async()=>{throw new Error('fixture voice error');};
  await assert.rejects(player.restart(),/fixture voice error/);
  assert.equal(player.destroyed,false);
});

test('queued restart sends compatible remembered filters with the track and normal playback does not replay them',async t=>{
 const {player,node,requests}=createPlayer(t);
 node.isNodeLink=true;node.backend=new (require('../dist').NodeLinkAdapter)('3.10.0',new Set(['filter:echo','filter:chorus']));
 player.voice.connect=async()=>{};
 player.filters.setEqualizer([{band:2,gain:0.1}]).setEcho({delay:50,mix:0.2}).setChorus({rate:1});
 node.backend.recordFeature('filter:chorus','unavailable');
 const first=createTrack('queued-recovery'),next=createTrack('ordinary');
 player.queue.add(first);player.queue.add(next);
 const suspendedFeatures=[];
 assert.equal(await player.restart({suspendedFeatures}),true);
 const play=requests.find(r=>typeof r.payload.track?.encoded==='string').payload;
 assert.deepEqual(play.filters,{equalizer:[{band:2,gain:0.1}],echo:{delay:50,mix:0.2}});
 assert.deepEqual(suspendedFeatures,['filter:chorus']);assert.deepEqual(player.filters.chorus,{rate:1});
 assert.equal(player.current.encoded,first.encoded);assert.equal(player.queue.size,1);
 assert.equal(await player.play(),true);
 assert.equal(requests.findLast(r=>typeof r.payload.track?.encoded==='string').payload.filters,undefined);
 assert.equal(player.current.encoded,next.encoded);
});
test('active restart projects the latest direct filter intent after its voice acknowledgement',async t=>{
 const {player,node}=createPlayer(t);player.voice.connect=async()=>{};player.current=createTrack('current-filter-recovery');
 player.filters.setLowPass({smoothing:10});
 const gate=deferred(),entered=deferred(),updates=[];
 node.rest.updatePlayer=async(_guild,payload)=>{
  updates.push(payload);
  if(payload.voice){entered.resolve();await gate.promise;}
  return payload;
 };
 const pending=player.restart();
 await entered.promise;player.filters.setLowPass({smoothing:30});gate.resolve();
 assert.equal(await pending,true);
 assert.deepEqual(updates.find(update=>update.track).filters,{lowPass:{smoothing:30}});
});
test('invalid queued recovery filter settings never consume a queued track or send a play PATCH',async t=>{
 const {player,requests}=createPlayer(t);player.voice.connect=async()=>{};
 const queued=createTrack('invalid-filter');player.queue.add(queued);player.filters.volume=99;
 assert.equal(await player.restart(),false);
 assert.equal(player.current,null);assert.equal(player.queue.first,queued);
 assert.equal(requests.some(r=>r.payload.track),false);
});
test('queued recovery cannot restore filters or consume a track after voice acknowledgement crosses sessions',async t=>{
 const {player,node,manager}=createPlayer(t);player.voice.connect=async()=>{};node.sessionId='old-session';
 const queued=createTrack('session-filter');player.queue.add(queued);player.filters.setLowPass({smoothing:20});
 const gate=deferred(),entered=deferred(),updates=[];
 node.rest.updatePlayer=async(_guild,payload)=>{updates.push(payload);if(payload.voice){entered.resolve();await gate.promise;}return payload;};
 let resumed=0;manager.on('playerResumed',()=>resumed++);
 const pending=player.restart();await entered.promise;node.sessionId='new-session';gate.resolve();
 assert.equal(await pending,false);assert.equal(resumed,0);
 assert.deepEqual(player.queue.tracks,[queued]);assert.equal(updates.length,1);assert.equal(updates[0].filters,undefined);
});

test('idle restart defers compatible settings until the first acknowledged track without an idle PATCH',async t=>{
 const {player,node,requests}=createPlayer(t);player.voice.connect=async()=>{};
 node.isNodeLink=true;node.backend=new (require('../dist').NodeLinkAdapter)('3.10.0',new Set(['filter:echo']));
 player.filters.setEcho({delay:50}).setLowPass({smoothing:10});
 const first=createTrack('idle-first'),second=createTrack('idle-second');
 player.queue.add(first);player.queue.add(second);
 assert.equal(await player.restart({startQueued:false}),true);
 assert.equal(requests.length,0);assert.deepEqual(player.queue.tracks,[first,second]);
 player.filters.setLowPass({smoothing:20});
 assert.equal(await player.play(),true);
 assert.deepEqual(requests.findLast(r=>r.payload.track).payload.filters,{lowPass:{smoothing:20},echo:{delay:50}});
 assert.equal(await player.play(),true);
 assert.equal(requests.findLast(r=>r.payload.track).payload.filters,undefined);
});
test('idle recovery remains pending after a rejected play and projects the latest settings on retry',async t=>{
 const {player,node}=createPlayer(t);player.voice.connect=async()=>{};
 player.filters.setLowPass({smoothing:10});const track=createTrack('idle-retry');player.queue.add(track);
 assert.equal(await player.restart({startQueued:false}),true);
 const updates=[];let rejected=false;
 node.rest.updatePlayer=async(_guild,payload)=>{updates.push(payload);if(payload.track&&!rejected){rejected=true;throw new Error('fixture play failure');}return payload;};
 assert.equal(await player.play(),false);assert.equal(player.queue.first,track);
 player.filters.setLowPass({smoothing:30});
 assert.equal(await player.play(),true);
 assert.deepEqual(updates.filter(x=>x.track).map(x=>x.filters),[{lowPass:{smoothing:10}},{lowPass:{smoothing:30}}]);
});
test('successful explicit filter apply consumes idle recovery without replaying animation on the next track',async t=>{
 const {player,node,requests}=createPlayer(t);player.voice.connect=async()=>{};
 node.isNodeLink=true;node.backend=new (require('../dist').NodeLinkAdapter)('3.10.0',new Set(['filter:echo','filter:transition']));
 player.filters.setEcho({delay:50});
 assert.equal(await player.restart(),true);
 await player.filters.apply({transitions:{echo:{durationMs:500,curve:'linear'}}});
 assert.deepEqual(requests.find(r=>r.payload.filters).payload.filters.echo.transition,{durationMs:500,curve:'linear'});
 assert.equal(await player.play({track:createTrack('explicit-apply')}),true);
 assert.equal(requests.findLast(r=>r.payload.track).payload.filters,undefined);
});
test('a replaced session during idle restart does not arm deferred recovery',async t=>{
 const {player,node,requests}=createPlayer(t);node.sessionId='old-session';player.filters.setLowPass({smoothing:10});
 const entered=deferred(),gate=deferred();player.voice.connect=()=>{entered.resolve();return gate.promise;};
 const pending=player.restart();await entered.promise;node.sessionId='new-session';gate.resolve();
 assert.equal(await pending,false);
 assert.equal(await player.play({track:createTrack('replacement-session')}),true);
 assert.equal(requests.findLast(r=>r.payload.track).payload.filters,undefined);
});
test('idle recovery token is not cleared by an older acknowledgement',()=>{
 const {requireIdleFilterRecovery,pendingIdleFilterRecovery,confirmIdleFilterRecovery}=require('../dist/src/players/IdleFilterRecovery');
 const player={};requireIdleFilterRecovery(player);const old=pendingIdleFilterRecovery(player);
 requireIdleFilterRecovery(player);const current=pendingIdleFilterRecovery(player);
 assert.notEqual(old,current);confirmIdleFilterRecovery(player,old);assert.equal(pendingIdleFilterRecovery(player),current);
 confirmIdleFilterRecovery(player,undefined);assert.equal(pendingIdleFilterRecovery(player),current);
 confirmIdleFilterRecovery(player,current);assert.equal(pendingIdleFilterRecovery(player),undefined);
});

test('deferred idle recovery projects against the session that actually starts playback',async t=>{
 const {player,node,requests}=createPlayer(t);player.voice.connect=async()=>{};
 node.isNodeLink=true;node.backend=new (require('../dist').NodeLinkAdapter)('3.10.0',new Set(['filter:echo']));
 node.sessionId='old-session';player.filters.setLowPass({smoothing:20}).setEcho({delay:50});
 assert.equal(await player.restart(),true);
 node.sessionId='new-session';node.backend=new (require('../dist').NodeLinkAdapter)('3.10.0',new Set());
 node.backend.recordFeature('filter:echo','unavailable');
 assert.equal(await player.play({track:createTrack('new-session-idle')}),true);
 assert.deepEqual(requests.findLast(r=>r.payload.track).payload.filters,{lowPass:{smoothing:20}});
 assert.deepEqual(player.filters.echo,{delay:50});
});
