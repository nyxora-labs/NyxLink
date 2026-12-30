'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { Manager } = require('../dist');
const { event } = require('../tests/helpers/v4-server.cjs');
const { withBackendLab } = require('../tests/helpers/backend-lab.cjs');
const { streamAudio } = require('../tests/helpers/pcm-evidence.cjs');
const { probeLoadStream } = require('../tests/helpers/stream-seek-probe.cjs');

function frequency(pcm, durationMs = 250) {
  const frames = Math.min(Math.floor(durationMs * 48), Math.floor(pcm.length / 4));
  if (frames < 4800) throw new Error('Not enough PCM to analyze frequency');
  let positiveEdges = 0;
  let previous = pcm.readInt16LE(0);
  for (let i = 1; i < frames; i++) {
    const current = pcm.readInt16LE(i * 4);
    if (previous <= 0 && current > 0) positiveEdges++;
    previous = current;
  }
  return positiveEdges / (frames / 48000);
}

(async () => {
  const checks = [];
  const profile = process.env.NYXLINK_NODELINK_PROFILE;
  let stage = 'profile';
  let result = { passed: false, checks, profile, scope:'NodeLink server WAV seek; no Discord voice' };
  const wire = [];
  const sdkRevision = process.env.NYXLINK_SEEK_SOURCE_REVISION;
  if (/^[0-9a-f]{40}$/.test(sdkRevision ?? '')) result.sdkRevision = sdkRevision;
  try {
    if (profile !== 'patched' && profile !== 'seek-dev' && profile !== 'seek-candidate') {
      throw new Error('This acceptance requires an explicitly source-pinned local NodeLink profile');
    }
    stage = 'backend-lab';
    await withBackendLab(async lab => {
      const backend = lab.backends.find(x => x.kind === 'nodelink');
      result = {...result, version:backend.version, image:backend.image, sourceRevision:backend.sourceRevision};
      const manager = new Manager({
        nodes:[backend],
        send(){throw new Error('Discord gateway not allowed');},
        options:{database:{type:'memory'},resume:false}
      });
      manager.on('nodeError',()=>{});
      try {
        const ready = event(manager,'nodeReady',15000);
        await manager.init('823456789012345678');
        const [node] = await ready;
        stage = 'fixture-load';
        const loaded = await node.rest.loadTracks(lab.seekMediaUrl);
        assert.equal(loaded.loadType,'track');
        assert.equal(loaded.data.info.sourceName,'http');
        const encoded=loaded.data.encoded;
        result.advertisedDurationMs = loaded.data.info.length;
        assert.ok(loaded.data.info.length === -1 || loaded.data.info.length === 3000, 'Unexpected fixture duration');

        stage = 'native-wire-diagnostics';
        for (const variant of [
          {name:'raw-position',format:'raw',position:500},
          {name:'wav-position',format:'wav',position:500},
          {name:'raw-range',format:'raw',position:0,range:'bytes=96000-'},
          {name:'wav-range',format:'wav',position:0,range:'bytes=96044-'}
        ]) wire.push(await probeLoadStream(backend,node.sessionId,encoded,variant));
        stage = 'known-duration-encoding';
        const encodedKnown = await node.rest.encodeTracksRemote([{encoded,info:{
          ...loaded.data.info,length:3000,isStream:false,isSeekable:true,position:0,details:[]
        }}]);
        assert.ok(Array.isArray(encodedKnown) && typeof encodedKnown[0]==='string');
        stage = 'known-duration-wav-position';
        const knownWav=await probeLoadStream(backend,node.sessionId,encodedKnown[0],
          {name:'known-wav-pos500',format:'wav',position:500});
        wire.push(knownWav);
        stage = 'known-duration-raw-range';
        const ranged=await probeLoadStream(backend,node.sessionId,encodedKnown[0],
          {name:'known-raw-range',format:'raw',position:0,range:'bytes=96000-'});
        wire.push(ranged);
        stage = 'raw-position-audio';
        const entire=await streamAudio(node.rest,encoded,{format:'raw',position:0});
        const seeked=await streamAudio(node.rest,encoded,{format:'raw',position:500});
        assert.ok(entire.evidence.bytes >= 550000 && entire.evidence.bytes <= 590000,
          'Full 3s decoded source size must be plausible');
        assert.equal(entire.evidence.bytes-seeked.evidence.bytes,96000,
          'Native NodeLink seek must return precisely 500ms fewer PCM bytes');
        assert.ok(seeked.evidence.nonZero>5000,'Native seek must preserve non-silent PCM');

        const before=frequency(entire.pcm);
        const after=frequency(seeked.pcm);
        assert.ok(before > 410 && before < 470,'Pre-seek fixture must contain 440Hz; got '+before);
        assert.ok(after > 820 && after < 940,'Native seek must begin in 880Hz segment; got '+after);
        checks.push({kind:'original-metadata raw PCM',bytesRemoved:96000,beforeHz:before,afterHz:after});

        stage = 'wav-position-audio';
        const wavSeek=await streamAudio(node.rest,encoded,{format:'wav',position:500});
        assert.equal(wavSeek.evidence.bytes,seeked.evidence.bytes,
          'Native WAV and raw seek must have same PCM length');
        const wavHz = frequency(wavSeek.pcm);
        assert.ok(wavHz > 820 && wavHz < 940,'WAV output must begin in 880Hz segment');
        checks.push({kind:'original-metadata WAV',outputBytes:wavSeek.data.length,afterHz:wavHz,complete:true});

        stage = 'known-duration-wav-position';
        assert.equal(knownWav.statusCode,200);
        assert.equal(knownWav.contentLength,480044);
        assert.equal(knownWav.bytes,480044);
        assert.equal(knownWav.complete,true);
        assert.equal(knownWav.errorCode,null);
        checks.push({kind:'finite-duration WAV',status:200,contentLength:knownWav.contentLength});

        stage = 'known-duration-raw-range';
        assert.equal(ranged.statusCode,206);
        assert.equal(ranged.contentLength,480000);
        assert.equal(ranged.bytes,480000);
        assert.equal(ranged.complete,true);
        assert.equal(ranged.errorCode,null);
        assert.match(String(ranged.contentRange),/^bytes 96000-575999\/576000$/);
        checks.push({kind:'finite-duration raw HTTP Range',status:206,bytes:ranged.bytes});

        stage = 'cleanup';
      } finally {await manager.shutdown();}
    },{streaming:true,mix:false});
    result.passed = true;
    stage = 'complete';
  } catch (error) {
    // Never publish arbitrary source/transport errors, URLs or track encodings.
    result.failureStage = stage;
    result.errorKind = error?.code === 'ERR_ASSERTION' ? 'ASSERTION_FAILED' : 'EXECUTION_FAILED';
  }
  result.wire = wire;
  await fs.mkdir('.runtime/extensions',{recursive:true});
  await fs.writeFile('.runtime/extensions/nodelink-wav-seek-repair-report.json',
    JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
  if(!result.passed)process.exitCode=1;
})().catch(err=>{console.error(err);process.exitCode=1});
