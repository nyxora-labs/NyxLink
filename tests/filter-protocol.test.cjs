const test = require('node:test');
const assert = require('node:assert/strict');
const {createPlayer,deferred} = require('./helpers/player.cjs');

test('built-in presets emit protocol-valid equalizer gains and unique bands', t => {
  const {player}=createPlayer(t);
  for (const name of player.filters.available) {
    player.filters.clear().enable(name);
    const payload=player.filters.toPayload();
    for (const band of payload.equalizer ?? []) assert.ok(band.gain>=-0.25 && band.gain<=1,name);
  }
  player.filters.clear().enableMultiple(['pop','bassboost-high']);
  const bands=player.filters.toPayload().equalizer;
  assert.equal(bands.length,15);
  assert.equal(bands[0].gain,0.6);
});

test('filter inputs and outgoing payloads do not share mutable objects',t=>{
  const {player}=createPlayer(t);
  const input={timescale:{pitch:1.2}};
  player.filters.define('custom',input).enable('custom');
  input.timescale.pitch=2;
  const payload=player.filters.toPayload();
  assert.equal(payload.timescale.pitch,1.2);
  payload.timescale.pitch=3;
  assert.equal(player.filters.toPayload().timescale.pitch,1.2);
  player.filters.clear().enable('nightcore');
  player.filters.toPayload().timescale.pitch=5;
  assert.equal(player.filters.toPayload().timescale.pitch,1.2);
});

test('invalid gain and nonfinite values are rejected; filter volume is not player volume',t=>{
  const {player}=createPlayer(t);
  assert.throws(()=>player.filters.setEqualizer([{band:0,gain:-0.5}]),RangeError);
  assert.throws(()=>player.filters.setEqualizer([{band:15,gain:0}]),RangeError);
  assert.throws(()=>player.filters.setSpeed(NaN));
  assert.throws(()=>player.filters.setPitch(Infinity));
  player.filters.setVolume(100);
  assert.equal(player.filters.toPayload().volume,5);
  assert.equal(player.volume,100);
  assert.throws(()=>player.filters.enable('constructor'));
});

test('presets cannot smuggle NodeLink-only filters into Lavalink',t=>{
  const {player}=createPlayer(t);
  player.filters.define('custom',{echo:{delay:100,decay:0.5}}).enable('custom');
  assert.throws(()=>player.filters.toPayload(),/NodeLink/);
});

test('filtersUpdate is emitted only after acknowledgement and does not overwrite player volume',async t=>{
  const {player,node,manager}=createPlayer(t);
  let events=0; manager.on('filtersUpdate',()=>events++);
  const pending=deferred();
  node.rest.updatePlayer=()=>pending.promise;
  const applying=player.filters.enable('nightcore').apply();
  assert.equal(events,0);
  pending.resolve({filters:{}});
  await applying;
  assert.equal(events,1);
  assert.equal(player.volume,100);
  node.rest.updatePlayer=async()=>{throw new Error('rejected');};
  await assert.rejects(player.filters.apply(),/rejected/);
  assert.equal(events,1);
});

test('bass and treble definitions preserve both sets of equalizer bands',t=>{
  const {player}=createPlayer(t);
  player.filters.define('both','bass=g=5,treble=g=5').enable('both');
  assert.equal(player.filters.toPayload().equalizer.length,12);
});

test('NodeLink 3.10 effects are detached, applied and suspended during Lavalink failover',async t=>{
  const {node,player,requests}=createPlayer(t);
  const {BackendDetector}=require('../dist');
  node.isNodeLink=true;
  node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true,filters:['reverb','flanger','phonograph','tesseract']});
  const reverb={roomSize:0.5,mix:0.2};
  player.filters.setReverb(reverb).setFlanger({rate:0.4,mix:0.3})
    .setPhonograph({crackle:0.1,flutter:0.2}).setTesseract({rotationHz:0.15});
  reverb.mix=0.9;
  const expected={reverb:{roomSize:0.5,mix:0.2},flanger:{rate:0.4,mix:0.3},
    phonograph:{crackle:0.1,flutter:0.2},tesseract:{rotationHz:0.15}};
  assert.deepEqual(player.filters.toPayload(),expected);
  await player.filters.apply();
  assert.deepEqual(requests.at(-1).payload.filters,expected);
  assert.equal(player.filters.toJSON().reverb.mix,0.2);
  const native=node.backend;
  node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
  const suspended=[];
  assert.deepEqual(player.filters.toPayload({compatibleOnly:true,suspended}),{});
  assert.deepEqual(suspended,['filter:reverb','filter:flanger','filter:phonograph','filter:tesseract']);
  assert.throws(()=>player.filters.toPayload(),/NodeLink/);
  assert.throws(()=>player.filters.setReverb({mix:0.5}),/NodeLink/);
  node.isNodeLink=true;node.backend=native;
  assert.deepEqual(player.filters.toPayload(),expected);
  native.recordFeature('filter:flanger','unavailable');
  assert.throws(()=>player.filters.toPayload(),/NodeLink/);
  native.recordFeature('filter:flanger','available');
  player.filters.remove('reverb').setFlanger();
  assert.deepEqual(player.filters.toPayload(),{phonograph:expected.phonograph,tesseract:expected.tesseract});
  player.filters.clear();
  assert.deepEqual(player.filters.toPayload(),{});
});

test('new effects reject nonfinite values and cannot bypass backend checks through presets',t=>{
  const {node,player}=createPlayer(t);
  player.filters.define('custom-room',{reverb:{roomSize:0.4}}).enable('custom-room');
  assert.throws(()=>player.filters.toPayload(),/NodeLink/);
  node.isNodeLink=true;
  node.backend=require('../dist').BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  player.filters.clear().setFlanger({rate:Infinity});
  assert.throws(()=>player.filters.toPayload(),RangeError);
});

test('NodeLink animation attaches native metadata only to the current application',async t=>{
  const {node,player,requests}=createPlayer(t);
  node.isNodeLink=true;
  node.backend=require('../dist').BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  player.filters.setEqualizer([{band:1,gain:0.2}]).setTimescale({speed:1.25}).setReverb({mix:0.3});
  const transitions={equalizer:{durationMs:500,curve:'linear'},timescale:{durationMs:0},reverb:{durationMs:250,curve:'sinusoidal'}};
  await player.filters.apply({transitions});
  assert.deepEqual(requests.at(-1).payload.filters,{
    equalizer:{bands:[{band:1,gain:0.2}],transition:transitions.equalizer},
    timescale:{speed:1.25,transition:transitions.timescale},
    reverb:{mix:0.3,transition:transitions.reverb}
  });
  assert.deepEqual(player.filters.toPayload(),{equalizer:[{band:1,gain:0.2}],timescale:{speed:1.25},reverb:{mix:0.3}});
  assert.equal(player.filters.toJSON().reverb.transition,undefined);
  await player.filters.apply();
  assert.deepEqual(requests.at(-1).payload.filters,player.filters.toPayload());
  node.isNodeLink=false;node.backend=require('../dist').BackendDetector.detect({version:{semver:'4.3.0'}});
  assert.deepEqual(player.filters.toPayload({compatibleOnly:true}),{equalizer:[{band:1,gain:0.2}],timescale:{speed:1.25}});
});

test('animation rejects inactive filters, invalid curves/durations and unsupported backends before transport',async t=>{
  const {node,player,requests}=createPlayer(t);
  player.filters.setTimescale({speed:1.25});
  await assert.rejects(player.filters.apply({transitions:{timescale:{durationMs:500}}}),/unavailable/);
  node.isNodeLink=true;node.backend=require('../dist').BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  for (const transitions of [{timescale:{durationMs:-1}},{timescale:{durationMs:Infinity}},{timescale:{durationMs:1.5}},{timescale:{durationMs:500,curve:'other'}},{volume:{durationMs:500}},{reverb:{durationMs:500}},null]) {
    await assert.rejects(player.filters.apply({transitions}),TypeError);
  }
  node.backend.recordFeature('filter:transition','unavailable');
  await assert.rejects(player.filters.apply({transitions:{timescale:{durationMs:500}}}),/unavailable/);
  assert.equal(requests.length,0);
});

test('raw update contract rejects animations on Lavalink and invalid native transitions',()=>{
  const {preparePlayerUpdate}=require('../dist/src/backends/ProtocolContracts');
  const native={filters:{equalizer:{bands:[{band:1,gain:0.2}],transition:{durationMs:500,curve:'exponential'}}}};
  assert.deepEqual(preparePlayerUpdate('nodelink',native),native);
  assert.throws(()=>preparePlayerUpdate('lavalink',native),/unavailable/);
  assert.throws(()=>preparePlayerUpdate('unknown',native),/unavailable/);
  assert.throws(()=>preparePlayerUpdate('nodelink',{filters:{timescale:{speed:1,transition:{durationMs:NaN}}}}),TypeError);
  assert.throws(()=>preparePlayerUpdate('lavalink',{filters:{filters:{lowpass:{smoothing:20,transition:{durationMs:100}}}}}),/unavailable/);
});

test('transition objects cannot enter replayable settings through legacy JavaScript presets',t=>{
  const {node,player}=createPlayer(t);
  node.isNodeLink=true;node.backend=require('../dist').BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
  player.filters.define('legacy-animation',{rotation:{rotationHz:0.2,transition:{durationMs:500}}}).enable('legacy-animation');
  assert.throws(()=>player.filters.toPayload(),/Filters.apply/);
});
