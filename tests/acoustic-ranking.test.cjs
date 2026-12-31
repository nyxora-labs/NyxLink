const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { acousticRecommendations } = require('../dist/src/autoplay/AcousticRecommendation');

const track = (id, sourceName = 'local', isStream = false) => ({
  encoded: id, getInfo: () => ({ identifier:id, sourceName, isStream })
});
function pcm(hz) {
  const data = Buffer.alloc(192000);
  for (let i = 0; i < 48000; i++) {
    const v = Math.round(Math.sin(2 * Math.PI * hz * i / 48000) * 12000);
    data.writeInt16LE(v, i*4); data.writeInt16LE(v,i*4+2);
  }
  return Readable.from([data.subarray(0,7),data.subarray(7)]);
}
function setup() {
  const node = { identifier:'node', isNodeLink:false, destroyed:false, rest:{} };
  const manager = { options:{sources:{disabledSources:[]}}, destroyed:false };
  const player = { node, manager, guildId:'guild' };
  const seed = track('seed'), candidates = [track('different'), track('similar')];
  const run = (options, signal = new AbortController().signal) => acousticRecommendations(node,player,seed,candidates,options,signal,()=>true);
  return {node,manager,player,seed,candidates,run};
}
test('native PCM is never fetched on Lavalink and ranks on a supported node', async () => {
  const {node,candidates,run} = setup();
  const requests = [], streams = [];
  node.rest.loadStream = async (payload, options) => {
    requests.push(payload);
    assert.ok(options.signal instanceof AbortSignal);
    const stream = pcm(payload.encodedTrack === 'different' ? 2600 : 440);
    streams.push(stream); return {stream};
  };
  const options = {source:'nodelink', sampleMs:1000};
  assert.equal(await run(options),candidates);
  assert.equal(requests.length,0);
  node.isNodeLink = true;
  assert.deepEqual(await run(options),[candidates[1]]);
  assert.equal(requests.length,3);
  assert.ok(requests.every(r => r.format==='raw' && r.position===0));
  assert.ok(streams.every(s=>s.destroyed));
  assert.deepEqual(await run(options),[candidates[1]]);
  assert.equal(requests.length,3);
});
test('two unresolved source callbacks retain slots after the deadline; no unbounded queue', async () => {
  const {candidates,run} = setup();
  const callbacks = [];
  const options = {source:'custom', timeoutMs:100, loadPcm:() => new Promise(resolve => callbacks.push(resolve))};
  const results = await Promise.all([run(options),run(options)]);
  assert.ok(results.every(result=>result===candidates));
  assert.equal(callbacks.length,2);
  assert.equal(await run(options),candidates);
  assert.equal(callbacks.length,2);
  const late = [pcm(440),pcm(440)];
  callbacks.forEach((resolve,i)=>resolve(late[i]));
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(late.every(s=>s.destroyed));
});
test('disabled providers and live seed skip PCM acquisition', async () => {
  const {node,manager,player,candidates,run} = setup();
  let reads=0;
  const options={source:'custom',sampleMs:1000,loadPcm:()=>{reads++;return pcm(440);}};
  manager.options.sources.disabledSources=['local'];
  assert.equal(await run(options),candidates);
  manager.options.sources.disabledSources=[];
  assert.equal(await acousticRecommendations(node,player,track('live','local',true),candidates,options,new AbortController().signal,()=>true),candidates);
  assert.equal(reads,0);
});

test('adaptive defaults use native PCM and preserve traditional fallback on Lavalink', async () => {
  const {node,candidates,run} = setup();
  let reads = 0;
  node.rest.loadStream = async payload => {
    reads++;
    return {stream:pcm(payload.encodedTrack === 'different' ? 2600 : 440)};
  };
  assert.equal(await run(undefined),candidates);
  assert.equal(reads,0);
  node.isNodeLink = true;
  assert.deepEqual(await run(undefined),[candidates[1]]);
  assert.equal(reads,3);
});
test('strict fallback returns no automatic candidate for missing audio, incompatible backend and timeout', async () => {
  const {node,candidates,run} = setup();
  assert.deepEqual(await run({fallback:'none'}),[]);
  assert.equal(await run({fallback:'traditional'}),candidates);
  node.isNodeLink = true;
  node.rest.loadStream = async ()=>{throw new Error('unavailable');};
  assert.deepEqual(await run({fallback:'none'}),[]);
  const options = {source:'custom',fallback:'none',timeoutMs:100,loadPcm:()=>new Promise(()=>{})};
  assert.deepEqual(await run(options),[]);
});
