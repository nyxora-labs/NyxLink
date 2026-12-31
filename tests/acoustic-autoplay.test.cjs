const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createPlayer, createTrack, deferred } = require('./helpers/player.cjs');
const { AutoPlayManager } = require('../dist/src/autoplay/AutoPlayManager');

function tone(hz) {
  const data = Buffer.alloc(192000);
  for (let frame = 0; frame < 48000; frame++) {
    const value = Math.round(Math.sin(2 * Math.PI * hz * frame / 48000) * 12000);
    data.writeInt16LE(value, frame * 4); data.writeInt16LE(value, frame * 4 + 2);
  }
  return Readable.from([data.subarray(0, 3), data.subarray(3)]);
}
const candidates = () => [createTrack('different'), createTrack('similar')];

test('custom PCM ranks acoustically similar tracks and reuses guild-scoped profiles', async t => {
  const { manager, node, player, requests } = createPlayer(t);
  const seed = createTrack('seed');
  let reads = 0;
  manager.options.acousticRecommendations = { source: 'custom', sampleMs: 1000, loadPcm(track, context) {
    reads++;
    assert.ok(Object.isFrozen(track) && Object.isFrozen(context));
    assert.equal(context.guildId, player.guildId);
    return tone(track.identifier === 'different' ? 2600 : 440);
  }};
  for (let i = 0; i < 2; i++) {
    player.recommendations = candidates();
    assert.equal(await AutoPlayManager.play(node, player, seed), true);
    assert.equal(requests.filter(r => r.payload.track?.encoded).at(-1).payload.track.encoded, 'encoded-similar');
  }
  assert.equal(reads, 3);
});

test('stop aborts a pending acoustic lookup and late source completion is closed', async t => {
  const { manager, node, player, requests } = createPlayer(t);
  const started = deferred(), response = deferred();
  let signal;
  manager.options.acousticRecommendations = { source: 'custom', loadPcm(_track, context) {
    signal = context.signal; started.resolve(); return response.promise;
  }};
  player.recommendations = candidates();
  const work = AutoPlayManager.play(node, player, createTrack('seed'));
  await started.promise;
  await player.stop();
  assert.equal(await work, false);
  assert.equal(signal.aborted, true);
  const late = tone(440); response.resolve(late);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(late.destroyed, true);
  assert.equal(requests.filter(r => r.payload.track?.encoded).length, 0);
});

test('manual queue takes priority over a pending acoustic lookup', async t => {
  const { manager, node, player, requests } = createPlayer(t);
  const started = deferred(), response = deferred();
  manager.options.acousticRecommendations = { source:'custom', loadPcm() {
    started.resolve(); return response.promise;
  }};
  player.recommendations = candidates();
  const work = AutoPlayManager.play(node, player, createTrack('seed'));
  await started.promise;
  const manual = createTrack('manual'); player.queue.add(manual);
  const data = tone(440); response.resolve(data);
  assert.equal(await work, false);
  assert.equal(data.destroyed, true);
  assert.deepEqual(player.queue.tracks,[manual]);
  assert.equal(requests.filter(r => r.payload.track?.encoded).length, 0);
});

test('time budget, unavailable audio and metadata preferences preserve ordinary autoplay', async t => {
  const { manager, node, player, requests } = createPlayer(t);
  const never = deferred();
  manager.options.acousticRecommendations = { source:'custom', timeoutMs:100, loadPcm: () => never.promise };
  player.recommendations = candidates();
  assert.equal(await AutoPlayManager.play(node, player, createTrack('seed')), true);
  assert.equal(requests.filter(r => r.payload.track?.encoded).length, 1);
  never.resolve(undefined);
  let reads = 0;
  manager.options.acousticRecommendations = { source:'custom', loadPcm() { reads++; return undefined; } };
  player.recommendations = candidates();
  manager.options.recommendations = { score: track => track.title === 'Track similar' ? 100 : 0 };
  assert.equal(await AutoPlayManager.play(node, player, createTrack('seed')), true);
  assert.equal(reads, 0);
  assert.equal(requests.filter(r => r.payload.track?.encoded).at(-1).payload.track.encoded, 'encoded-similar');
});

test('the default adaptive strategy ranks NodeLink PCM and explicit false disables PCM reads', async t => {
  const {manager,node,player,requests} = createPlayer(t);
  node.isNodeLink = true;
  let reads = 0;
  node.rest.loadStream = async payload => {
    reads++;
    return {stream:tone(payload.encodedTrack === 'encoded-different' ? 2600 : 440)};
  };
  player.recommendations = candidates();
  assert.equal(await AutoPlayManager.play(node, player, createTrack('seed')), true);
  assert.equal(requests.filter(r=>r.payload.track?.encoded).at(-1).payload.track.encoded,'encoded-similar');
  assert.equal(reads,3);
  manager.options.acousticRecommendations = false;
  player.recommendations = candidates();
  assert.equal(await AutoPlayManager.play(node, player, createTrack('seed')),true);
  assert.equal(reads,3);
});
test('strict acoustic fallback does not select a track on an unsupported node', async t => {
  const {manager,node,player,requests} = createPlayer(t);
  manager.options.acousticRecommendations = {fallback:'none'};
  player.recommendations = candidates();
  assert.equal(await AutoPlayManager.play(node, player, createTrack('seed')),false);
  assert.equal(requests.filter(r=>r.payload.track?.encoded).length,0);
});
