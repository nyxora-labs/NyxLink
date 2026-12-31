const test = require('node:test');
const assert = require('node:assert/strict');
const { Manager, Memory, TrackCodec, PlayerSnapshotCodec } = require('../dist');
const { DatabaseManager } = require('../dist/src/managers/DatabaseManager');
const { createPlayer, createTrack, deferred } = require('./helpers/player.cjs');

const guild = '123456789012345678';
const channel = '223456789012345678';
const key = `players.${guild}`;
function snapshot() {
  const current = createTrack('review');
  current.userData = { custom: { retained: true } };
  return { schemaVersion: 1, revision: null, data: {
    guildId: guild, voiceChannelId: channel, current: TrackCodec.serialize(current),
    queue: [], previous: [], volume: 62, playing: false, paused: true,
    autoPlay: false, autoLeave: false, loop: 'off',
  } };
}
function database(t) {
  const adapter = new Memory();
  const manager = new Manager({ nodes: [{ host: '127.0.0.1', port: 2333, password: 'test' }],
    options: { database: { type: 'memory', adapter } } });
  const db = manager.database = new DatabaseManager(manager);
  t.after(() => db.shutdown());
  return { manager, db, adapter };
}

test('the snapshot returned by import cannot mutate its persisted metadata or revision', async t => {
  const { db } = database(t);
  const imported = await db.importPlayer(snapshot(), null);
  const revision = imported.revision;
  imported.data.current.userData.custom.retained = false;
  imported.data.volume = 999;
  const stored = await db.exportPlayer(guild);
  assert.equal(stored.revision, revision);
  assert.equal(stored.data.volume, 62);
  assert.equal(stored.data.current.userData.custom.retained, true);
});

test('reading the whole players collection cannot mutate a record without a revision change', async t => {
  const { db } = database(t);
  await db.set(key, snapshot().data);
  const before = await db.exportPlayer(guild);
  const players = await db.get('players');
  players[guild].volume = 999;
  players[guild].current.userData.custom.retained = false;
  const stored = await db.exportPlayer(guild);
  assert.equal(stored.revision, before.revision);
  assert.equal(stored.data.volume, 62);
  assert.equal(stored.data.current.userData.custom.retained, true);
});

test('reading a nested player value cannot mutate stored metadata through an alias', async t => {
  const { db } = database(t);
  await db.set(key, snapshot().data);
  const before = await db.exportPlayer(guild);
  const metadata = await db.get(`${key}.current.userData`);
  metadata.custom.retained = false;
  const stored = await db.exportPlayer(guild);
  assert.equal(stored.revision, before.revision);
  assert.equal(stored.data.current.userData.custom.retained, true);
});

test('a queued player write captures input before the caller mutates it', async t => {
  const { db, adapter } = database(t);
  const entered = deferred();
  const release = deferred();
  const set = adapter.set.bind(adapter);
  adapter.set = async (entry, value) => {
    if (entry === 'blocker') { entered.resolve(); await release.promise; }
    return set(entry, value);
  };
  const blocker = db.set('blocker', true);
  await entered.promise;
  const input = snapshot().data;
  const writing = db.set(key, input);
  input.volume = 999;
  input.current.userData.custom.retained = false;
  release.resolve();
  await Promise.all([blocker, writing]);
  const stored = await db.exportPlayer(guild);
  assert.equal(stored.data.volume, 62);
  assert.equal(stored.data.current.userData.custom.retained, true);
});

test('an import captures its input before pending earlier storage writes complete', async t => {
  const { db, adapter } = database(t);
  const entered = deferred();
  const release = deferred();
  const set = adapter.set.bind(adapter);
  adapter.set = async (entry, value) => {
    if (entry === 'blocker') { entered.resolve(); await release.promise; }
    return set(entry, value);
  };
  const blocker = db.set('blocker', true);
  await entered.promise;
  const input = snapshot();
  const importing = db.importPlayer(input, null);
  input.data.volume = 999;
  input.data.current.userData.custom.retained = false;
  release.resolve();
  await Promise.all([blocker, importing]);
  const stored = await db.exportPlayer(guild);
  assert.equal(stored.data.volume, 62);
  assert.equal(stored.data.current.userData.custom.retained, true);
});

test('removing a player field advances revision and invalidates an older import expectation', async t => {
  const { db } = database(t);
  const input = snapshot().data;
  input.textChannelId = '323456789012345678';
  await db.set(key, input);
  const before = await db.exportPlayer(guild);
  assert.equal(await db.remove(`${key}.textChannelId`), true);
  const after = await db.exportPlayer(guild);
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.data.textChannelId, undefined);
  await assert.rejects(db.importPlayer(before, before.revision), { code: 'SNAPSHOT_CONFLICT' });
  assert.equal((await db.exportPlayer(guild)).revision, after.revision);
});

test('setting an entire player record to undefined removes it rather than leaving a revision-only record', async t => {
  const { db } = database(t);
  await db.set(key, snapshot().data);
  await db.set(key, undefined);
  assert.equal(await db.has(key), false);
  assert.equal(await db.exportPlayer(guild), undefined);
});

test('future stored player schema is protected from field updates, deletion and import', async t => {
  const { db, adapter } = database(t);
  const future = { ...snapshot().data, schemaVersion: 100, revision: 'future-format-revision' };
  await adapter.set(key, future);
  await assert.rejects(db.set(`${key}.volume`, 77));
  await assert.rejects(db.remove(key));
  await assert.rejects(db.importPlayer(snapshot(), future.revision));
  assert.deepEqual(await adapter.get(key), future);
});

test('synchronous player creation is blocked while a stored snapshot import is committing', async t => {
  const { manager, node, player: old } = createPlayer(t);
  manager.players.players.delete(guild);
  const entered = deferred();
  const release = deferred();
  const adapter = manager.database.provider;
  const compareAndSet = adapter.compareAndSet.bind(adapter);
  adapter.compareAndSet = async (...args) => {
    if (args[0] === key) { entered.resolve(); await release.promise; }
    return compareAndSet(...args);
  };
  const importing = manager.database.importPlayer(snapshot(), null);
  await entered.promise;
  try {
    assert.throws(() => manager.players.create({ guildId: guild, voiceChannelId: channel, node: node.identifier }), { code: 'SNAPSHOT_CONFLICT' });
    assert.equal(manager.players.has(guild), false);
  } finally { release.resolve(); }
  await importing;
  adapter.compareAndSet = compareAndSet;
  const created = manager.players.create({ guildId: guild, voiceChannelId: channel, node: node.identifier });
  created.stopHealthCheck();
  t.after(() => created.stopHealthCheck());
  assert.notEqual(created, old);
  assert.equal(manager.players.get(guild), created);
});

test('export rejects a stored record whose guild identity differs from its storage key', async t => {
  const { db, adapter } = database(t);
  const corrupt = { ...snapshot().data, guildId: '323456789012345678' };
  await adapter.set(key, corrupt);
  await assert.rejects(db.exportPlayer(guild));
  assert.deepEqual(await adapter.get(key), corrupt);
});

test('JSON normalization cannot turn validated filter state into a scalar snapshot value', () => {
  const input = snapshot();
  input.data.filters = new Date('2026-01-01T00:00:00.000Z');
  assert.throws(() => PlayerSnapshotCodec.parse(input));
});

test('JSON normalization cannot turn validated track plugin metadata into a scalar snapshot value', () => {
  const input = snapshot();
  input.data.current.pluginInfo = new Date('2026-01-01T00:00:00.000Z');
  assert.throws(() => PlayerSnapshotCodec.parse(input));
});


test('queue preload preference round-trips through live export, storage and import', async t => {
  const {manager,node,player}=createPlayer(t);
  const {NodeLinkAdapter}=require('../dist');
  node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set(['nextTrack']));
  await manager.database.set(key,{guildId:guild,voiceChannelId:channel,node:node.identifier});
  const before=await manager.database.exportPlayer(guild);
  assert.equal(player.getQueuePreloadOptions(),undefined);
  const configured={enabled:true,leadMs:25000};
  player.setQueuePreload(configured);configured.leadMs=999;
  await manager.database.flush();
  const exported=await player.exportSnapshot();
  assert.deepEqual(exported.data.queuePreload,{enabled:true,leadMs:25000});
  assert.notEqual(exported.revision,before.revision);
  const stored=await manager.database.exportPlayer(guild);
  assert.deepEqual(stored.data.queuePreload,exported.data.queuePreload);
  const detached=player.getQueuePreloadOptions();detached.enabled=false;
  assert.equal(player.getQueuePreloadState().enabled,true);
  player.setQueuePreload({enabled:false});
  const disabled=await manager.database.exportPlayer(guild);
  assert.deepEqual(disabled.data.queuePreload,{enabled:false,leadMs:35000});
  const {db}=database(t);
  const imported=await db.importPlayer(exported,null);
  assert.deepEqual(imported.data.queuePreload,{enabled:true,leadMs:25000});
  assert.deepEqual((await db.exportPlayer(guild)).data.queuePreload,imported.data.queuePreload);
});

test('session adoption restores dormant queue preload preference without replaying native state',async t=>{
  const {manager,node,player,requests}=createPlayer(t);
  const {BackendDetector,NodeLinkAdapter}=require('../dist');
  node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set(['nextTrack']));
  await manager.database.set(key,{guildId:guild,voiceChannelId:channel,node:node.identifier});
  player.setQueuePreload({enabled:true,leadMs:22000});
  await manager.database.flush();
  manager.players.players.delete(guild);
  node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}},{},new Set());
  node.sessionId='restored-session';
  node.rest.getPlayers=async()=>[{guildId:guild,track:null,volume:50,paused:true,state:{position:0}}];
  const detach=manager.on('playerCreate',p=>{p.stopHealthCheck();p.voice.connect=async()=>{};});
  try{await node._resumePlayers();}finally{detach();}
  const restored=manager.players.get(guild);
  assert.ok(restored);assert.notEqual(restored,player);
  assert.deepEqual(restored.getQueuePreloadState(),{enabled:true,leadMs:22000,status:'suspended'});
  assert.equal(restored.getCrossfade(),undefined);
  assert.equal(restored.getNextTrack(),undefined);
  for(let i=0;i<20;i++)restored.requestQueuePreload();
  assert.equal(restored.pendingCommands,0);
  assert.equal(requests.some(r=>r.payload.nextTrack!==undefined),false);
  assert.deepEqual((await manager.database.exportPlayer(guild)).data.queuePreload,{enabled:true,leadMs:22000});
  restored.setQueuePreload({enabled:false});
  assert.deepEqual((await manager.database.exportPlayer(guild)).data.queuePreload,{enabled:false,leadMs:35000});
});


test('snapshot restores crossfade intent without treating it as a native acknowledgement or reservation',async t=>{
 const {manager,node,player,requests}=createPlayer(t);
 const {NodeLinkAdapter}=require('../dist');
 node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set(['nextTrack']));
 node.sessionId='original-session';
 await manager.database.set(key,{guildId:guild,voiceChannelId:channel,node:node.identifier});
 await player.setCrossfade({enabled:true,duration:1500,mode:'smart'});
 player.setQueuePreload({enabled:true,leadMs:25000});
 const exported=await player.exportSnapshot();
 assert.deepEqual(exported.data.crossfade,{enabled:true,duration:1500,mode:'smart'});
 assert.deepEqual((await manager.database.exportPlayer(guild)).data.crossfade,exported.data.crossfade);
 manager.players.players.delete(guild);
 node.sessionId='restored-session';
 node.rest.getPlayers=async()=>[{guildId:guild,track:null,volume:50,paused:false,state:{position:0},crossfade:exported.data.crossfade}];
 const detach=manager.on('playerCreate',p=>{p.stopHealthCheck();p.voice.connect=async()=>{};});
 const count=requests.length;
 try{await node._resumePlayers();}finally{detach();}
 const restored=manager.players.get(guild);
 assert.ok(restored);
 assert.deepEqual(restored.getCrossfade(),exported.data.crossfade);
 assert.equal(restored.getCrossfadeApplicationStatus(),'unconfirmed');
 assert.equal(restored.getQueuePreloadState().status,'needs-clear');
 assert.equal(requests.length,count);
 assert.equal(await restored.play({track:createTrack('restored-crossfade')}),true);
 assert.equal(restored.getCrossfadeApplicationStatus(),'acknowledged');
 assert.deepEqual(requests.findLast(r=>r.payload.track?.encoded==='encoded-restored-crossfade').payload.crossfade,exported.data.crossfade);
 restored.current.position=160000;
 const next=createTrack('after-clear');restored.queue.add(next);
 restored.requestQueuePreload();
 assert.equal(restored.preloadJob,undefined);
 assert.equal(requests.some(r=>r.payload.nextTrack?.encoded===next.encoded),false);
 await restored.clearNextTrack();
 restored.requestQueuePreload();
 for(let i=0;i<16&&restored.preloadJob;i++)await restored.preloadJob;
 assert.equal(restored.getQueuePreloadState().status,'reserved');
 assert.equal(requests.filter(r=>r.payload.nextTrack?.encoded===next.encoded).length,1);
});


test('native audio preferences round-trip independently of active track selection and remain dormant on Lavalink',async t=>{
 const {manager,node,player,requests}=createPlayer(t);
 const {NodeLinkAdapter,BackendDetector}=require('../dist');
 node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set(['nextTrack']));
 node.sessionId='first-session';
 await manager.database.set(key,{guildId:guild,voiceChannelId:channel,node:node.identifier});
 const fading={enabled:true,trackStart:{type:'tape',duration:100},ducking:{enabled:true,duration:500,targetVolume:0.2}};
 await player.setFading(fading);
 await player.setLoudnessNormalizer(false);
 await player.updatePlayer({ducking:true});
 player.setAudioTrackId('future-id');
 assert.equal(await player.play({track:createTrack('active-native'),audioTrackId:'active-id'}),true);
 const exported=await player.exportSnapshot();
 assert.deepEqual(exported.data.fading,fading);
 assert.equal(exported.data.ducking,true);assert.equal(exported.data.loudnessNormalizer,false);
 assert.equal(exported.data.audioTrackId,'future-id');
 assert.deepEqual(exported.data.current.audioTrackSelection,{id:'active-id'});
 const stored=await manager.database.exportPlayer(guild);
 assert.deepEqual(stored.data.fading,exported.data.fading);
 assert.deepEqual(stored.data.current.audioTrackSelection,{id:'active-id'});
 assert.equal(stored.data.audioTrackId,'future-id');
 manager.players.players.delete(guild);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}},{},new Set());
 const restored=manager.players.restore({...stored.data,node:node.identifier});
 restored.stopHealthCheck();
 // Restored metadata must not recreate Discord voice credentials. Simulate a new gateway handshake.
 assert.equal(restored.voice.sessionId,null);
 assert.equal(restored.voice.endpoint,null);
 restored.voice.sessionId='fixture-new-voice-session';
 restored.voice.token='fixture-new-voice-token';
 restored.voice.endpoint='test.invalid';
 assert.deepEqual(restored.getNativeAudioPreferences(),{fading,loudnessNormalizer:false,ducking:true,audioTrackId:'future-id'});
 for(const feature of ['fading','loudnessNormalizer','ducking']) assert.equal(restored.getNativeAudioApplicationStatus(feature),'suspended');
 assert.equal(await restored.play({track:createTrack('plain-lava')}),true);
 const plain=requests.findLast(r=>r.payload.track?.encoded==='encoded-plain-lava').payload;
 assert.equal(plain.fading,undefined);assert.equal(plain.loudnessNormalizer,undefined);assert.equal(plain.ducking,undefined);assert.equal(plain.track.audioTrackId,undefined);
 node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set(['nextTrack']));node.sessionId='new-session';
 assert.equal(restored.getNativeAudioApplicationStatus('fading'),'unconfirmed');
 assert.equal(await restored.play({track:createTrack('future-native')}),true);
 const native=requests.findLast(r=>r.payload.track?.encoded==='encoded-future-native').payload;
 assert.deepEqual(native.fading,fading);assert.equal(native.loudnessNormalizer,false);assert.equal(native.ducking,true);assert.equal(native.track.audioTrackId,'future-id');
 for(const feature of ['fading','loudnessNormalizer','ducking']) assert.equal(restored.getNativeAudioApplicationStatus(feature),'acknowledged');
 restored.setAudioTrackId(undefined);
 const cleared=await manager.database.exportPlayer(guild);
 assert.equal(cleared.data.audioTrackId,undefined);
 assert.deepEqual(cleared.data.current.audioTrackSelection,{id:'future-id'});
});
