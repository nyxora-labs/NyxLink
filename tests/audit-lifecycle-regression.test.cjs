const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { Rest, Track } = require('../dist');
const { VoiceConnectionState } = require('../dist/src/typings/types');
const { createPlayer, createTrack, deferred } = require('./helpers/player.cjs');

test('destroy terminates voice even after player has been fenced (P01)', async t => {
  const { manager, player } = createPlayer(t);
  const sent = [];
  manager.send = (_, packet) => sent.push(packet);
  player.voice.state = VoiceConnectionState.CONNECTED;
  player.connected = true;
  await Promise.all([player.destroy(), player.destroy()]);
  assert.equal(player.voice.state, VoiceConnectionState.DESTROYED);
  assert.equal(player.connected, false);
  assert.equal(player.voice.sessionId, null);
  assert.equal(player.voice.token, null);
  assert.equal(player.voice.endpoint, null);
  assert.equal(sent.filter(p => p.d.channel_id === null).length, 1);
});

test('a guild remains reserved while its player is being destroyed (P02)', async t => {
  const { manager, node, player } = createPlayer(t);
  const entered = deferred(), release = deferred();
  node.rest.destroyPlayer = async () => { entered.resolve(); await release.promise; };
  const destroying = player.destroy();
  await entered.promise;
  assert.throws(() => manager.players.create({guildId: player.guildId, voiceChannelId: player.voiceChannelId}), /destruction is in progress/);
  release.resolve();
  await destroying;
  assert.equal(manager.players.has(player.guildId), false);
});

test('destroy cancels a voice attempt awaited by the command queue (P04, P12)', { timeout: 1000 }, async t => {
  const { player } = createPlayer(t);
  player.voice.sessionId = player.voice.token = player.voice.endpoint = null;
  const entered = deferred();
  const pending = player.commands.enqueue(() => {
    const result = player.voice.connect({selfDeaf:true,selfMute:false});
    entered.resolve();
    return result;
  });
  const cancelled = assert.rejects(pending, /Voice destroyed/);
  await entered.promise;
  await player.destroy();
  await cancelled;
  assert.equal(player.voice.connectionTimeout, null);
  assert.equal(player.voice.listenerCount('connect'), 0);
  assert.equal(player.voice.listenerCount('disconnect'), 0);
  assert.equal(player.voice.state, VoiceConnectionState.DESTROYED);
});

test('storage failure still removes player and emits terminal event (P07)', async t => {
  const { manager, player } = createPlayer(t);
  const events = [];
  manager.on('playerDestroyed', p => events.push(p));
  manager.database.remove = async () => { throw new Error('storage offline'); };
  await assert.rejects(player.destroy(), /storage offline/);
  assert.equal(manager.players.has(player.guildId), false);
  assert.deepEqual(events, [player]);
});

test('default REST deletion rejects unauthorized cleanup, but accepts missing player (P10)', async t => {
  const { node, player } = createPlayer(t);
  let status = 401;
  const server = http.createServer((req,res) => { res.writeHead(status); res.end(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  node.port = server.address().port;
  node.sessionId = 'fixture-session';
  const rest = new Rest(node);
  await assert.rejects(rest.destroyPlayer(player.guildId), e => e.statusCode === 401);
  status = 404;
  await rest.destroyPlayer(player.guildId);
});

test('destroyed reference cannot write a new or successor record (P11, N09)', async t => {
  const { manager, node, player } = createPlayer(t);
  await player.destroy();
  player.setAutoPlay(true);
  await player.updateData('autoPlay', true);
  assert.equal(await manager.database.get('players.' + player.guildId), undefined);
  const successor = new player.constructor(manager,node,{guildId:player.guildId,voiceChannelId:player.voiceChannelId,autoPlay:false});
  t.after(() => successor.stopHealthCheck());
  manager.players.players.set(player.guildId, successor);
  await successor.updateData('autoPlay', false);
  await player.updateData('autoPlay', true);
  assert.equal((await manager.database.get('players.'+player.guildId)).autoPlay, false);
});

test('destroyed players cannot restart health polling (N08)', async t => {
  const { player } = createPlayer(t);
  await player.destroy();
  player.startHealthCheck();
  assert.equal(player.healthCheckTimer, undefined);
});

test('resume after a second pause is not suppressed by a debounce (N03)', async t => {
  const { player, requests } = createPlayer(t);
  await player.pause();
  await player.resume();
  await player.pause();
  await player.resume();
  assert.equal(player.paused,false);
  assert.deepEqual(requests.map(r=>r.payload.paused),[true,false,true,false]);
});

test('recovery is opt-out and stalled time accumulates between health checks (N06/N07)', async t => {
  const { manager, player } = createPlayer(t);
  player.connected = player.playing = true;
  player.current = createTrack('stuck');
  manager.options.playerHealth = {checkInterval:10000,maxStuckCount:1,silenceTimeout:1e9,autoRecover:false};
  let recovered = 0;
  player.recoverFromStuck = async () => {recovered++;};
  const original = Date.now;
  let now = original();
  Date.now = () => now;
  try {
    player.lastPosition = 0;
    player.lastPositionTime = now;
    for(let i=0;i<4;i++) { now += 10000; await player.performHealthCheck(); }
    assert.equal(recovered,0);
    manager.options.playerHealth.autoRecover = true;
    now += 10000;
    await player.performHealthCheck();
    assert.equal(recovered,1);
  } finally { Date.now = original; }
});

test('clearing requester removes serialized requester (N17)', () => {
  const track = createTrack('requester');
  track.setRequester({id:'fixture'});
  track.setRequester(null);
  assert.equal(track.requester, null);
  assert.equal(track.toJSON().userData.requester, undefined);
});

async function started(t) {
  const c = createPlayer(t);
  c.node.sessionId = 'fixture-session';
  c.node.updateRecommendations = async () => {};
  await c.player.play({track:createTrack('a')});
  const request = c.requests.findLast(r => r.payload.track?.encoded).payload.track;
  const wire = {...c.player.current.toJSON(),userData:request.userData};
  await c.node.handleTrackStart(c.player,{track:wire});
  return {...c,wire};
}

test('natural queue end persists idle state (N02)', async t => {
  const { player,node,manager,wire } = await started(t);
  player.setAutoPlay(false);
  await node.handleTrackEnd(player,{reason:'finished',track:wire});
  await manager.database.flush();
  const stored = await manager.database.get('players.'+player.guildId);
  assert.equal(stored.current,null);
  assert.equal(stored.playing,false);
  assert.equal(stored.paused,false);
});

test('turning autoplay off during lookup still finishes the empty queue (N16)', async t => {
  const { player,node,manager,wire } = await started(t);
  let ends = 0;
  manager.on('queueEnd',()=>ends++);
  const entered = deferred(), release = deferred();
  node.handleAutoPlay = async () => { entered.resolve(); await release.promise; return false; };
  const pending = node.handleTrackEnd(player,{reason:'finished',track:wire});
  await entered.promise;
  player.setAutoPlay(false);
  release.resolve();
  await pending;
  assert.equal(ends,1);
  assert.equal(player.current,null);
});

test('setVoiceState sends gateway state for an already connected player (P03)', async t => {
  const { manager,player } = createPlayer(t);
  const sent = [];
  manager.send = (_,packet)=>sent.push(packet);
  player.voice.state = VoiceConnectionState.CONNECTED;
  player.connected = true;
  const target = '323456789012345678';
  await player.setVoiceState({channelId:target,selfMute:true});
  assert.equal(sent.length,1);
  assert.equal(sent[0].d.channel_id,target);
  assert.equal(sent[0].d.self_mute,true);
  await player.voice.handleStateUpdate({guild_id:player.guildId,channel_id:target,session_id:'moved'});
  assert.equal(player.voiceChannelId,target);
  await manager.database.flush();
  assert.equal((await manager.database.get('players.'+player.guildId)).voiceChannelId,target);
});

test('a connector attached after ready initializes the manager (P09)', async t => {
  const { manager } = createPlayer(t);
  const { EventEmitter } = require('node:events');
  const { Connectors } = require('../dist');
  const client = new EventEmitter();
  client.user = {id:'323456789012345678'};
  client.isReady = ()=>true;
  let calls = 0;
  manager.init = async id => { assert.equal(id,client.user.id); calls++; return manager; };
  const connector = new Connectors.DiscordJs();
  connector.setManager(manager);
  connector.listen(client);
  t.after(()=>connector.dispose());
  assert.equal(calls,1);
});

test('a paused restored player reports playing after a successful resume (N15)', async t => {
  const { player,node,wire } = await started(t);
  await player.pause();
  node.rest.getPlayers = async () => [{guildId:player.guildId,paused:true,volume:100,state:{position:30000},track:wire}];
  await require('../dist/src/nodes/SessionRecovery').resumeSessionPlayers(node);
  assert.equal(player.current.position,30000);
  assert.equal(player.paused,true);
  assert.equal(player.playing,false);
  await player.resume();
  assert.equal(player.paused,false);
  assert.equal(player.playing,true);
});

test('explicit track null is a negative play acknowledgement (N18)', async t => {
  const { player,node } = createPlayer(t);
  node.rest.updatePlayer = async guildId => ({guildId,track:null});
  assert.equal(await player.play({track:createTrack('rejected')}),false);
  assert.equal(player.playing,false);
  assert.equal(player.current,null);
});
