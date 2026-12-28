const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { BackendDetector } = require('../dist');
const { createPlayer, createTrack, deferred } = require('./helpers/player.cjs');
const { playbackGuard } = require('../dist/src/players/PlaybackGuard');

function enable(node) {
  node.isNodeLink = true;
  node.backend = BackendDetector.detect({ version: { semver: '3.10.0' }, isNodelink: true });
  node.sessionId = 'mix-session';
}

test('mix requests and responses use verified envelopes and 0..1 volume via real HTTP', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const track = JSON.parse(JSON.stringify(createTrack('overlay').toJSON()));
  const created = { id: 'mix-1', track, volume: 0.25 };
  let response = created;
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : undefined });
    if (req.method === 'PATCH' || req.method === 'DELETE') { res.writeHead(204); res.end(); return; }
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(response));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  node.port = server.address().port;
  assert.deepEqual(await player.addMix(track.encoded, { volume: 0.25 }), created);
  assert.equal(calls[0].body.volume, 0.25);
  response = { mixes: [{ ...created, position: 25, startTime: Date.now() }] };
  assert.equal((await player.getMixes()).mixes[0].position, 25);
  assert.equal(await player.updateMixVolume('mix-1', 0.5), player);
  assert.equal(await player.removeMix('mix-1'), player);
  const before = calls.length;
  for (const volume of [-1, 2, NaN, Infinity]) {
    await assert.rejects(player.addMix(track.encoded, { volume }), TypeError);
    await assert.rejects(player.updateMixVolume('mix-1', volume), TypeError);
  }
  await assert.rejects(player.removeMix('../invalid'), TypeError);
  assert.equal(calls.length, before);
  response = { mixes: [{ ...created, position: -1, startTime: 0 }] };
  node.backend = BackendDetector.detect({ version: { semver: '3.10.0' }, isNodelink: true });
  await assert.rejects(player.getMixes(), { code: 'INVALID_PROTOCOL_RESPONSE' });
  assert.equal(node.backend.featureStatus('mix:list'), 'unknown', 'malformed response does not certify support');
  response = { ...created, track: { encoded: 'broken' } };
  await assert.rejects(player.addMix(track.encoded), { code: 'INVALID_PROTOCOL_RESPONSE' });
});

test('concurrent mix writes are serialized and a failed operation does not poison later commands', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const entered = deferred(), release = deferred(), calls = [];
  node.rest.updateMixLayerVolume = async () => { calls.push('update'); entered.resolve(); await release.promise; throw new Error('backend rejection'); };
  node.rest.removeMixLayer = async () => { calls.push('remove'); };
  const first = player.updateMixVolume('mix-1', 0.5);
  const rejected = assert.rejects(first, /backend rejection/);
  await entered.promise;
  const second = player.removeMix('mix-1');
  await Promise.resolve(); assert.deepEqual(calls, ['update']);
  release.resolve(); await rejected; await second;
  assert.deepEqual(calls, ['update', 'remove']);
});

test('queued mix commands are cancelled when a new playback intent supersedes them', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const entered = deferred(), release = deferred(); let removed = 0;
  node.rest.updateMixLayerVolume = async () => { entered.resolve(); await release.promise; };
  node.rest.removeMixLayer = async () => { removed++; };
  const first = player.updateMixVolume('mix-1', 0.5); const firstRejected = assert.rejects(first, { code: 'PLAYER_OPERATION_CANCELLED' });
  await entered.promise;
  const second = player.removeMix('mix-1'); const secondRejected = assert.rejects(second, { code: 'PLAYER_OPERATION_CANCELLED' });
  playbackGuard(player).invalidate(); release.resolve();
  await Promise.all([firstRejected, secondRejected]);
  assert.equal(removed, 0);
});

test('late mix responses cannot be returned as current state after session replacement', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const entered = deferred(), release = deferred();
  node.rest.getMixLayers = async () => { entered.resolve(); await release.promise; return { mixes: [] }; };
  const pending = player.getMixes(); const rejected = assert.rejects(pending, { code: 'PLAYER_OPERATION_CANCELLED' });
  await entered.promise; node.sessionId = 'replacement-session'; release.resolve(); await rejected;
});

test('Lavalink mix operations reject before making any HTTP request', async t => {
  const { player } = createPlayer(t);
  await assert.rejects(player.addMix('opaque'), { code: 'FEATURE_UNAVAILABLE' });
  await assert.rejects(player.getMixes(), { code: 'FEATURE_UNAVAILABLE' });
});


test('mix creation resolves a foreign backend Track before sending its encoded layer', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const track = createTrack('foreign-overlay'); track.backend = 'lavalink';
  const resolved = { ...track.toJSON(), encoded: 'nodelink-fixture-encoding' };
  const calls = [];
  node.rest.loadTracks = async query => { calls.push(['resolve', query]); return { loadType:'track', data:resolved }; };
  node.rest.addMixLayer = async (_, body) => {
    calls.push(['add', body]);
    return { id:'mix-resolved', track:resolved, volume:body.volume };
  };
  const created = await player.addMix(track, {volume:0.3,userData:{fixture:true}});
  assert.equal(created.id,'mix-resolved');
  assert.deepEqual(calls,[['resolve',track.uri],['add',{track:{encoded:resolved.encoded,userData:{fixture:true}},volume:0.3}]]);
  assert.equal(track.encoded,'encoded-foreign-overlay');
  assert.equal(track.backend,'lavalink');
});

test('cancelled mix resolution unblocks queued playback without posting a layer', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const track = createTrack('cancelled-overlay'); track.backend = 'lavalink';
  const entered = deferred(); let added = 0;
  node.rest.loadTracks = async () => {entered.resolve();return new Promise(()=>{});};
  node.rest.addMixLayer = async () => { added++; };
  const pending = player.addMix(track);
  const rejected = assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
  await entered.promise;
  const stopped = player.stop();
  await rejected; await stopped;
  assert.equal(added,0);
});

test('an acknowledged late mix creation is compensated only in its original live session', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const track = createTrack('late-overlay').toJSON();
  const entered = deferred(), release = deferred(), calls = [];
  node.rest.addMixLayer = async () => {
    calls.push('add');entered.resolve();await release.promise;
    return {id:'late-mix',track,volume:0.5};
  };
  node.rest.removeMixLayer = async (_,id) => {calls.push(['remove',id]);};
  const pending = player.addMix(track.encoded);
  const rejected = assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
  await entered.promise;playbackGuard(player).invalidate();release.resolve();await rejected;
  assert.deepEqual(calls,['add',['remove','late-mix']]);
});

test('a late mix creation must not delete anything in a replacement session', async t => {
  const { node, player } = createPlayer(t); enable(node);
  const track = createTrack('replacement-overlay').toJSON();
  const entered = deferred(), release = deferred();let removed=0;
  node.rest.addMixLayer = async () => {entered.resolve();await release.promise;return {id:'late-id',track,volume:0.5};};
  node.rest.removeMixLayer = async () => {removed++;};
  const pending = player.addMix(track.encoded);
  const rejected = assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
  await entered.promise;node.sessionId='replacement';release.resolve();await rejected;
  assert.equal(removed,0);
});

test('mix Track input respects disabled sources while opaque encoded input remains low-level', async t => {
  const { manager,node,player } = createPlayer(t); enable(node);
  manager.options.sources.disabledSources=['ytmusic'];
  const track=createTrack('disabled-overlay');track.backend='nodelink';track.sourceName='youtubemusic';
  let added=0;
  node.rest.addMixLayer=async()=>{added++;return {id:'fixture',track:track.toJSON(),volume:0.5};};
  await assert.rejects(player.addMix(track),/disabled track source/i);
  assert.equal(added,0);
  await player.addMix(track.encoded);
  assert.equal(added,1);
});

test('invalid injected mixer responses cannot report successful layer creation or listing', async t => {
  const { node,player }=createPlayer(t);enable(node);
  node.rest.addMixLayer=async()=>({id:'invalid',track:{},volume:0.5});
  node.rest.getMixLayers=async()=>({mixes:[{id:'invalid'}]});
  await assert.rejects(player.addMix('fixture'),{code:'INVALID_PROTOCOL_RESPONSE'});
  await assert.rejects(player.getMixes(),{code:'INVALID_PROTOCOL_RESPONSE'});
});
