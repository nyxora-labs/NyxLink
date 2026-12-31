const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { Manager } = require('../dist');
const { event } = require('../tests/helpers/v4-server.cjs');
const { withBackendLab } = require('../tests/helpers/backend-lab.cjs');
const { streamAudio } = require('../tests/helpers/pcm-evidence.cjs');
const { verifyAcousticBackend } = require('../tests/helpers/acoustic-backend.cjs');
const { probeLoadStream } = require('../tests/helpers/stream-seek-probe.cjs');
const checks = [];
function fixtureFrequency(pcm) {
  const frames=Math.min(12000,Math.floor(pcm.length/4));
  assert.ok(frames>=4800,'Not enough fixture PCM to measure frequency');
  let edges=0,previous=pcm.readInt16LE(0);
  for(let i=1;i<frames;i++){
    const sample=pcm.readInt16LE(i*4);
    if(previous<=0&&sample>0)edges++;
    previous=sample;
  }
  return edges/(frames/48000);
}
const guild = '923456789012345678';
const other = '923456789012345679';
const mixerGuild = '923456789012345680';
let version;
let image;
let seekEvidence = { status: 'not-run' };
let seekWireProbes = [];
let seekMetadataProbe = { status: 'not-run' };
(async () => {
  let failure;
  try {
    await withBackendLab(async lab => {
      const backend = lab.backends.find(n => n.kind === 'nodelink');
      version = backend.version; image = backend.image;
      const manager = new Manager({
        nodes: [backend],
        send() { throw new Error('No Discord gateway use allowed'); },
        options: { database: { type: 'memory' }, resume: false }
      });
      manager.on('nodeError', () => {});
      let node;
      try {
        const ready = event(manager, 'nodeReady', 15000);
        await manager.init('823456789012345678'); [node] = await ready;
        const health = await node.getSourceHealth();
        assert.equal(typeof health.enabled, 'boolean');
        assert.equal(typeof health.summary.total, 'number');
        checks.push('validated source-health endpoint');
        if(version==='3.10.0'){
          const {readNodeLinkControlEvent}=require('../dist');
          const observations=new Map();let detach,timer;
          const observed=new Promise((resolve,reject)=>{
            detach=manager.on('nodeRaw',(_node,payload)=>{
              if(payload.guildId!==guild)return;
              const value=readNodeLinkControlEvent(payload);
              if(value?.kind==='created'||value?.kind==='volume') observations.set(value.kind,value);
              if(observations.has('created')&&observations.has('volume')) resolve();
            });
            timer=setTimeout(()=>reject(new Error('Native player creation/volume gateway observation not received')),8000);
          });
          try{
            await Promise.all([node.rest.updatePlayer(guild,{volume:35,paused:true}),observed]);
            assert.equal(observations.get('created').guildId,guild);
            assert.equal(observations.get('volume').volume,35);
            for(const value of observations.values())assert.equal(Object.hasOwn(value,'voice'),false);
            checks.push('official 3.10 native created and volume WebSocket payloads projected without voice data');
          }finally{clearTimeout(timer);detach?.();}
        }else await node.rest.updatePlayer(guild, { volume: 35, paused: true });
        await node.rest.updatePlayer(other, { volume: 35, paused: true });
        const group = await node.rest.createGroup({id:'lab-radio',guildIds:[guild,other]});
        assert.deepEqual(new Set(group.guildIds),new Set([guild,other]));
        assert.ok((await node.rest.getGroups()).some(g=>g.id==='lab-radio'));
        assert.equal((await node.rest.getGroup('lab-radio')).id,'lab-radio');
        const updated = await node.rest.updateGroup('lab-radio',{volume:25,paused:true});
        assert.equal(updated.errors?.length ?? 0,0);
        assert.equal(updated.players.length,2);
        assert.ok(updated.players.every(p=>p.volume===25));
        if(version==='3.10.0'){
          const removed=await node.rest.updateGroup('lab-radio',{players:{remove:[other]},volume:26});
          assert.deepEqual(removed.guildIds,[guild]);
          assert.deepEqual(removed.players.map(p=>p.guildId),[guild]);
          const restored=await node.rest.updateGroup('lab-radio',{players:{add:[other]},volume:27});
          assert.equal(restored.players.length,2);assert.equal(restored.errors?.length??0,0);
          assert.ok(restored.players.every(p=>p.volume===27));
          const empty=await node.rest.updateGroup('lab-radio',{players:{remove:[guild,other]}});
          assert.deepEqual(empty.guildIds,[]);assert.deepEqual(empty.players,[]);
          checks.push('official 3.10 group membership add/remove and empty group outcomes');
        }
        await node.rest.deleteGroup('lab-radio');
        assert.ok(!(await node.rest.getGroups()).some(g=>g.id==='lab-radio'));
        assert.equal((await node.rest.getPlayers()).length,2);
        checks.push('group CRUD and per-member volume without voice');
        const sb = await node.rest.getSponsorBlock(guild);
        assert.equal(typeof sb.enabled,'boolean');
        const changed = await node.rest.updateSponsorBlock(guild,{enabled:false,categories:['sponsor'],actionTypes:['skip'],skipMarginMs:250});
        assert.equal(changed.enabled,false);
        await node.rest.clearSponsorBlock(guild);
        checks.push('SponsorBlock read/update/clear without external provider request');
        const ack = await node.rest.updatePlayer(guild,{crossfade:{enabled:true,duration:5000,curve:'sinusoidal',mode:'smart',minBufferMs:250,bufferMs:0}});
        assert.ok(ack);
        await node.rest.updatePlayer(guild,{crossfade:{enabled:false}});
        checks.push('crossfade PATCH accepted (not audible mixing evidence)');
        if (version === '3.10.0') {
          const {projectFilterEvent}=require('../dist/src/backends/FilterEventProjection');
          let detach, timer;
          const observed=new Promise((resolve,reject)=>{
            detach=manager.on('nodeRaw',(_node,payload)=>{
              if(payload.op==='event'&&payload.type==='FiltersChangedEvent'&&payload.guildId===guild)resolve(payload.filters);
            });
            timer=setTimeout(()=>reject(new Error('Native FiltersChangedEvent was not received')),8000);
          });
          try{
            const [,native]=await Promise.all([
              node.rest.updatePlayer(guild,{filters:{equalizer:[{band:1,gain:0.2}],timescale:{speed:1.1},lowpass:{smoothing:20},echo:{delay:50,mix:0.2,transition:{durationMs:500,curve:'linear'}}}}),
              observed,
            ]);
            const projected=projectFilterEvent(native);
            assert.deepEqual(projected.equalizer,[{band:1,gain:0.2}]);
            assert.equal(projected.timescale.speed,1.1);
            assert.equal(projected.lowPass.smoothing,20);
            assert.deepEqual(projected.echo,{delay:50,mix:0.2});
            const remote=await node.rest.getPlayer(guild);
            assert.equal(remote.filters.filters.lowpass.smoothing,20);
            const {playbackStateReconciliation}=require('../dist/src/players/PlaybackStateReconciliation');
            const local={track:null,volume:remote.volume,paused:remote.paused,connected:false,channel:'',filters:{lowPass:{smoothing:20},echo:{delay:50,mix:0.2}},native:{},suspended:false};
            const readback=playbackStateReconciliation(node,local,'read',remote);
            assert.equal(readback.filters.controls.lowPass,Object.hasOwn(remote.filters.filters.lowpass,'transition')?'unknown':'match');
            assert.equal(remote.filters.filters.echo.delay,50);
            assert.equal(readback.filters.nativeControls.echo,'unknown');
            assert.deepEqual(readback.filters.transitions.echo,{state:'stored',transition:{durationMs:500,curve:'linear'}});
            checks.push('official 3.10 native gateway filter event and lowpass/echo GET configuration and stored animation metadata projected (not audible DSP evidence)');
          }finally{clearTimeout(timer);detach?.();}
        }
        const loaded = await node.rest.loadTracks(lab.mediaUrl);
        assert.equal(loaded.loadType,'track');
        // These assertions process actual bytes streamed by a pinned NodeLink
        // server from a locally synthesized tone. No voice/gateway is involved.
        const encoded = loaded.data.encoded;
        const full = await streamAudio(node.rest, encoded);
        assert.ok(full.evidence.bytes >= 96000 && full.evidence.bytes <= 210000,
          'Expected decoded full-length 48 kHz stereo samples');
        assert.ok(full.evidence.nonZero > 4000 && full.evidence.rms > 10,
          'Actual decoded audio must contain a substantial non-silent signal');
        checks.push('real local WAV decode: streamed 48 kHz stereo PCM (not Discord voice)');

        const raw = await streamAudio(node.rest, encoded, { format: 'raw' });
        assert.match(String(raw.headers['content-type']), /audio\/l16/i);
        assert.ok(Math.abs(raw.evidence.durationMs - full.evidence.durationMs) < 120,
          'Raw and WAV requests must decode comparable track duration');
        assert.ok(raw.evidence.rms > 10,
          'Raw PCM response must contain decoded sound');
        checks.push('raw PCM stream: verified non-silent decoded samples');
        await verifyAcousticBackend(manager, node, guild, true, checks);

        const muted = await streamAudio(node.rest, encoded, { volume: 0 });
        assert.ok(muted.evidence.bytes >= 96000, 'Muted stream must retain audio frames');
        assert.ok(muted.evidence.rms < Math.max(2, full.evidence.rms * 0.03),
          'Volume zero must actually silence the output PCM');
        checks.push('volume zero: actual PCM signal attenuation confirmed');

        const quiet = await streamAudio(node.rest, encoded, { volume: 25 });
        assert.ok(quiet.evidence.nonZero > 100, 'Quiet stream must still have signal');
        assert.ok(quiet.evidence.rms > muted.evidence.rms + 1,
          'Quarter-volume stream must be louder than muted stream');
        assert.ok(quiet.evidence.rms < full.evidence.rms * 0.8,
          'Quarter-volume stream must attenuate the actual PCM signal');
        checks.push('volume 25 versus 100: actual PCM RMS attenuation confirmed');

        // The pinned NodeLink build has repeatedly reset HTTP streams when
        // seeking into generated WAVs (both 1 s and 3 s fixtures). Keep an
        // explicit, independently inspectable probe; do not advertise seek as
        // verified, and do not hide regression in the supported PCM checks.
        let longerEncoded;
        let knownRangeEncoded;
        let longerTrackInfo;
        let longerDurationMs;
        try {
          const longer = await node.rest.loadTracks(lab.seekMediaUrl);
          longerEncoded = longer?.data?.encoded;
          longerTrackInfo = longer?.data?.info;
          assert.equal(longer.loadType, 'track');
          const longerFull = await streamAudio(node.rest, longer.data.encoded);
          const durationMs = longerFull.evidence.durationMs;
          longerDurationMs = durationMs;
          assert.ok(durationMs > 2500 && durationMs < 3500,
            'Expected three-second decoded seek fixture, got ' + durationMs.toFixed(1) + ' ms');
          const resumed = await streamAudio(node.rest, longer.data.encoded, { position: 500 });
          const trimmedMs = durationMs - resumed.evidence.durationMs;
          assert.ok(trimmedMs > 300 && trimmedMs < 700,
            '500 ms seek must trim about half a second of PCM; got ' + trimmedMs.toFixed(1) + ' ms');
          assert.ok(resumed.evidence.rms > 10 && resumed.evidence.nonZero > 1000,
            'Seeked stream must contain non-silent PCM');
          seekEvidence = { status: 'verified', requestedPositionMs: 500, observedTrimMs: trimmedMs };
          checks.push('500 ms seek: verified shorter non-silent decoded three-second fixture');
        } catch (error) {
          seekEvidence = {
            status: 'failed',
            requestedPositionMs: 500,
            code: typeof error?.code === 'string' ? error.code : 'unknown',
            message: String(error?.message ?? error).slice(0, 240),
          };
          console.warn('NodeLink seek probe not verified:', JSON.stringify(seekEvidence));
          if (process.env.NYXLINK_REQUIRE_SEEK === '1') throw new Error('Strict seek verification failed');
        }

        // Probe the same media through four independent wire combinations.
        // These measurements are *diagnostic*: a completed response alone
        // cannot prove that the decoded audio starts at the right position.
        if (typeof longerEncoded === 'string') {
          const variants = [
            { name: 'wav-position', format: 'wav', position: 500 },
            { name: 'raw-position', format: 'raw', position: 500 },
            { name: 'wav-range', format: 'wav', position: 0, range: 'bytes=96044-' },
            { name: 'raw-range', format: 'raw', position: 0, range: 'bytes=96000-' },
          ];
          for (const variant of variants) {
            seekWireProbes.push(await probeLoadStream(backend, node.sessionId, longerEncoded, variant));
          }
          console.log('NodeLink seek wire diagnostics:', JSON.stringify(seekWireProbes));

          // The built-in HTTP source advertises length=-1 even for a finite
          // WAV. Probe a *test-only* re-encoded track with the observed full
          // PCM duration to distinguish unknown-length handling from actual
          // decoder seeking failures. Do not change public track metadata.
          if (Number.isFinite(longerDurationMs) && longerDurationMs > 2500 &&
              longerTrackInfo && typeof longerTrackInfo === 'object') {
            try {
              const encodedKnown = await node.rest.encodeTracksRemote([{
                encoded: longerEncoded,
                info: {
                  ...longerTrackInfo,
                  length: Math.round(longerDurationMs),
                  isStream: false,
                  isSeekable: true,
                  position: 0,
                  details: [],
                },
              }]);
              assert.ok(Array.isArray(encodedKnown) && typeof encodedKnown[0] === 'string');
              knownRangeEncoded = encodedKnown[0];
              const knownRange = await probeLoadStream(backend, node.sessionId, encodedKnown[0],
                { name:'raw-range-known-duration', format:'raw', position:0, range:'bytes=96000-' });
              const knownPosition = await probeLoadStream(backend, node.sessionId, encodedKnown[0],
                { name:'wav-position-known-duration', format:'wav', position:500 });
              seekMetadataProbe = {
                status: 'observed',
                advertisedOriginalDurationMs: longerTrackInfo.length,
                originalIsStream: longerTrackInfo.isStream,
                assertedDurationMs: Math.round(longerDurationMs),
                knownRange, knownPosition,
              };
              console.log('NodeLink known-duration seek diagnostics:', JSON.stringify(seekMetadataProbe));
            } catch (error) {
              seekMetadataProbe = {
                status:'failed',
                code: typeof error?.code === 'string' ? error.code : 'unknown',
                message: String(error?.message ?? error).slice(0,240),
                advertisedOriginalDurationMs: longerTrackInfo.length,
              };
              console.warn('NodeLink known-duration probe unavailable:', JSON.stringify(seekMetadataProbe));
            }
          }

        }
        // Real workaround acceptance: NodeLink's native seek for this HTTP
        // WAV is still broken. The explicit client seek decodes from zero,
        // drops 500 ms of raw PCM and returns only the real audio tail.
        assert.equal(typeof longerEncoded, 'string', 'Seek fixture must resolve');
        const baselinePcm = await streamAudio(node.rest, longerEncoded, { format:'raw', position:0 });
        const trimmedPcm = await streamAudio(node.rest, longerEncoded,
          { format:'raw', position:500 }, { seekMode:'pcm-trim' });
        const removed = baselinePcm.evidence.bytes - trimmedPcm.evidence.bytes;
        assert.equal(removed, 500 * 192, 'Client seek must remove exactly 500 ms of PCM');
        assert.ok(trimmedPcm.evidence.rms > 10 && trimmedPcm.evidence.nonZero > 1000,
          'Client-seek tail must contain actual non-silent audio');
        const expected = baselinePcm.data.subarray(removed);
        assert.equal(trimmedPcm.data.length, expected.length, 'Client seek must preserve the remaining decoded frames');
        const beforeHz=fixtureFrequency(baselinePcm.pcm),afterHz=fixtureFrequency(trimmedPcm.pcm);
        assert.ok(beforeHz>410&&beforeHz<470,'Expected 440Hz before crop, got '+beforeHz);
        assert.ok(afterHz>820&&afterHz<940,'Expected 880Hz after crop, got '+afterHz);
        // Do not conflate backend seekEvidence (still failed) with client mode.
        checks.push('explicit client PCM seek: 500 ms removed, '+beforeHz+'Hz -> '+afterHz+'Hz fixture transition, backend native seek still unresolved');
        if (version === '3.10.0') {
          assert.equal(typeof knownRangeEncoded, 'string', 'Known finite-duration fixture required for Range checks');
          const readRange = async (format, range) => {
            const response = await node.rest.loadStream({encodedTrack:knownRangeEncoded,format},{range});
            const chunks=[];let bytes=0;
            for await(const chunk of response.stream){
              bytes+=chunk.length;
              if(bytes>1920) throw new Error('Range response exceeded test byte budget');
              chunks.push(chunk);
            }
            assert.equal(response.statusCode,206);
            return {data:Buffer.concat(chunks),headers:response.headers};
          };
          const head=await node.rest.getNodeLinkDecodedStreamInfo(knownRangeEncoded,{format:'wav',range:'bytes=0-43'});
          assert.equal(head.statusCode,206);assert.equal(head.contentLength,44);
          assert.equal(head.contentRange.start,0);assert.equal(head.contentRange.end,43);
          const rawHead=await node.rest.getNodeLinkDecodedStreamInfo(knownRangeEncoded,{format:'raw',range:'bytes=0-1919'});
          assert.equal(rawHead.statusCode,206);assert.equal(rawHead.contentLength,1920);
          checks.push('official NodeLink 3.10 decoded HEAD metadata range without client audio stream');
          const formatsHead=await node.rest.getNodeLinkSourceStreamInfo(knownRangeEncoded,{format:'formats',allowSourceResolution:true});
          assert.equal(formatsHead.contentType,'application/json');assert.ok(formatsHead.contentLength>0);
          const passthroughHead=await node.rest.getNodeLinkSourceStreamInfo(knownRangeEncoded,{format:'passthrough',allowSourceResolution:true,range:'bytes=0-43'});
          assert.equal(passthroughHead.statusCode,206);assert.equal(passthroughHead.rangeApplied,true);
          assert.equal(passthroughHead.contentLength,44);assert.equal(passthroughHead.contentRange.start,0);assert.equal(passthroughHead.contentRange.end,43);
          checks.push('official NodeLink 3.10 source formats HEAD and original HTTP bytes 0-43 HEAD metadata');
          const wavHeader=await readRange('wav','bytes=0-43');
          assert.equal(wavHeader.data.length,44);
          assert.equal(wavHeader.data.toString('ascii',0,4),'RIFF');
          assert.equal(wavHeader.data.toString('ascii',8,12),'WAVE');
          assert.match(wavHeader.headers['content-range'],/^bytes 0-43\/\d+$/);
          const rawRange=await readRange('raw','bytes=0-1919');
          assert.equal(rawRange.data.length,1920);
          assert.match(rawRange.headers['content-range'],/^bytes 0-1919\/\d+$/);
          checks.push('official 3.10 decoded WAV header and raw PCM byte ranges with actual 206 responses');
        }
        if (version === '3.10.0') {
          // The local WAV is the generated three-second fixture mounted read-only
          // inside the isolated container. Local WAV metadata is unknown length;
          // create a separate finite test-only encoding, not a production rewrite.
          const local = await node.rest.loadTracks('/fixtures/seek-tone.wav');
          assert.equal(local.loadType,'track');
          assert.equal(local.data.info.sourceName,'local');
          const open = await node.rest.createHlsSession(local.data.encoded,{segmentDuration:1});
          assert.equal(open.complete,false);assert.equal(open.segmentCount,0);
          const finite = await node.rest.encodeTracksRemote([{encoded:local.data.encoded,info:{
            ...local.data.info,length:3000,isStream:false,position:0,details:[]
          }}]);
          assert.ok(Array.isArray(finite)&&typeof finite[0]==='string');
          const vod=await node.rest.createHlsSession(finite[0],{segmentDuration:1});
          assert.equal(vod.complete,true);assert.equal(vod.segmentCount,3);assert.equal(vod.durationMs,3000);
          assert.notEqual(vod.sessionId,open.sessionId);
          assert.deepEqual(await node.rest.getHlsPlaylist(vod.sessionId),vod);
          const init=await node.rest.getHlsInitSegment(vod.sessionId);
          assert.equal(init.toString('ascii',4,8),'ftyp');
          const first=await node.rest.getHlsSegment(vod.sessionId,0);
          const second=await node.rest.getHlsSegment(vod.sessionId,1);
          const third=await node.rest.getHlsSegment(vod.sessionId,2);
          // The native muxer may emit one synthetic Opus silence packet after EOF.
          // Require substantial mdat content on each advertised fixture fragment;
          // this measures transport and packetization, not audible codec quality.
          function mediaPayloadBytes(value){
            let offset=0;
            while(offset<value.length){
              const size=value.readUInt32BE(offset);
              if(value.toString('ascii',offset+4,offset+8)==='mdat')return size-8;
              offset+=size;
            }
            return 0;
          }
          for(const fragment of [first,second,third]){
            assert.equal(fragment.toString('ascii',4,8),'styp');
            assert.ok(mediaPayloadBytes(fragment)>300,'Expected populated media payload, not single silence packet');
          }
          assert.notDeepEqual(first,second);
          const playlistHead=await node.rest.getHlsResourceInfo(vod.sessionId,{kind:'playlist'});
          assert.equal(playlistHead.contentLength,Buffer.byteLength(vod.playlist));
          const initHead=await node.rest.getHlsResourceInfo(vod.sessionId,{kind:'init'});
          assert.equal(initHead.contentLength,init.length);
          const mediaHead=await node.rest.getHlsResourceInfo(vod.sessionId,{kind:'segment',index:2,allowPreparation:true});
          assert.equal(mediaHead.contentLength,third.length);
          checks.push('official NodeLink 3.10 HLS HEAD playlist, init and cached media length');
          const headOptions={allowSessionCreation:true,segmentDuration:1};
          const createdPlaylist=await node.rest.createHlsSessionResourceInfo(finite[0],{kind:'playlist'},headOptions);
          assert.equal(createdPlaylist.contentLength,Buffer.byteLength((await node.rest.getHlsPlaylist(createdPlaylist.sessionId)).playlist));
          const createdInit=await node.rest.createHlsSessionResourceInfo(finite[0],{kind:'init'},headOptions);
          assert.equal(createdInit.contentLength,(await node.rest.getHlsInitSegment(createdInit.sessionId)).length);
          const createdSegment=await node.rest.createHlsSessionResourceInfo(finite[0],{kind:'segment',index:0,allowPreparation:true},headOptions);
          const createdBytes=await node.rest.getHlsSegment(createdSegment.sessionId,0);
          assert.equal(createdSegment.contentLength,createdBytes.length);
          assert.ok(mediaPayloadBytes(createdBytes)>300);
          assert.equal(new Set([vod.sessionId,createdPlaylist.sessionId,createdInit.sessionId,createdSegment.sessionId]).size,4);
          checks.push('official NodeLink 3.10 explicit HLS HEAD creation for playlist, init and populated media');
          await assert.rejects(node.rest.getHlsInitSegment('missing-fixture-session'),{statusCode:404});
          await assert.rejects(node.rest.getHlsPlaylist('missing-fixture-session'),{statusCode:400});
          assert.equal(node.backend.featureStatus('hls'),'available');
          assert.deepEqual(await node.rest.getHlsInitSegment(vod.sessionId),init);
          checks.push('official 3.10 open/VOD HLS manifests, fMP4 init and three populated media fragments, missing session isolation');
        }
        const lyrics = await node.rest.loadLyrics(loaded.data.encoded,{type:'onlyCaptions',source:'youtube',lang:'es'});
        assert.ok(lyrics && ['empty','error','lyrics'].includes(lyrics.loadType));
        checks.push('captions request with disabled providers');
        if(version==='3.10.0'){
          const withoutProvider=await node.rest.loadLyrics(encoded,{type:'captions'});
          assert.equal(withoutProvider.loadType,'empty');
          assert.deepEqual(withoutProvider.data,{});
          assert.deepEqual(await node.rest.getNodeLinkChapters(encoded),[]);
          const legacyChapters=await node.rest.loadChapters(encoded);
          assert.deepEqual(legacyChapters,{loadType:'chapters',data:[]});
          await node.rest.subscribeLyrics(other,false);
          await node.rest.unsubscribeLyrics(other);
          checks.push('official 3.10 local fixture empty captions/chapters and idle lyrics subscription lifecycle');
        }
        if(version==='3.10.0'){
          const duck=await node.rest.updatePlayer(mixerGuild,{ducking:false,paused:true});
          assert.ok(duck);
          assert.deepEqual(await node.rest.getMixLayers(mixerGuild),{mixes:[]});
          await assert.rejects(node.rest.updateMixLayerVolume(mixerGuild,'missing-layer',0.5),{statusCode:404});
          await assert.rejects(node.rest.removeMixLayer(mixerGuild,'missing-layer'),{statusCode:404});
          await assert.rejects(node.rest.addMixLayer(mixerGuild,{track:{encoded},volume:0.5}),{statusCode:500});
          assert.deepEqual(await node.rest.getMixLayers(mixerGuild),{mixes:[]});
          checks.push('official 3.10 ducking PATCH and mixer empty/missing/inactive-player contracts (no active mixing)');
          assert.deepEqual(await node.rest.getNodeLinkWorkerSnapshots(),[]);
          assert.deepEqual(await node.rest.getWorkers(),{loadType:'workers',data:[]});
          const connection=await node.rest.getNodeLinkConnectionSnapshot();
          assert.ok(['disabled','unknown','good','average','bad','disconnected'].includes(connection.status));
          const metrics=await node.rest.getNodeLinkMetrics({allowLoopbackHttp:true});
          assert.match(metrics,/^# HELP nodelink_/m);
          await assert.rejects(node.rest.getNodeLinkMetrics({allowLoopbackHttp:true,authorization:{type:'bearer',token:'invalid-fixture-metrics-credential'}}),{statusCode:401});
          assert.equal(node.backend.featureStatus('metrics'),'available');
          assert.equal(node.circuit.state,'closed');
          checks.push('official 3.10 empty noncluster workers, connection projection and authenticated Prometheus metrics (invalid auth rejected)');
          const snapshots=await node.rest.collectNodeLinkProfilerSnapshots({code:backend.password,scope:'master',allowLoopbackHttp:true,allowStreaming:true,sampleCount:2,intervalMs:700,timeoutMs:10000});
          assert.equal(snapshots.length,2);
          for(const sample of snapshots){assert.equal(sample.snapshot.scope,'master');assert.equal(sample.snapshot.master.success,true);assert.ok(Number.isSafeInteger(sample.snapshot.master.memory.rss));assert.ok(Array.isArray(sample.warnings));}
          checks.push('official NodeLink 3.10 bounded native profiler master SSE snapshots');
          assert.equal(snapshots.at(-1).snapshot.master.heapSamplingActive,false);
          const sequence=await node.rest.runNodeLinkProfilerSequence({code:backend.password,scope:'master',allowLoopbackHttp:true,action:'allocTop',confirm:true,allowResourceImpact:true,allowExistingSamplingStop:true,durationMs:1000,timeoutMs:15000});
          assert.equal(sequence.durationMs,1000);
          const started=sequence.steps.started.master,stopped=sequence.steps.stopped.master;
          assert.equal(typeof started.success,'boolean');assert.equal(typeof stopped.success,'boolean');
          if(started.success){assert.equal(stopped.success,true);assert.equal(stopped.artifactCreated,true);}
          else assert.equal(stopped.success,false);
          checks.push('official NodeLink 3.10 allocation sequence acknowledgement: '+(started.success?'sampling executed and artifact reported':'runtime refused sampling; no success claimed'));
        }
      } finally {
        try {
          if(node?.connected){
            for(const id of version==='3.10.0'?[guild,other,mixerGuild]:[guild,other]) await node.rest.destroyPlayer(id).catch(()=>{});
          }
        } finally {await manager.shutdown();}
      }
    },{streaming:true,mix:true,acoustic:true,hls:process.env.NYXLINK_NODELINK_PROFILE==='release',metrics:process.env.NYXLINK_NODELINK_PROFILE==='release',profiler:process.env.NYXLINK_NODELINK_PROFILE==='release'});
  } catch(error) {failure=error instanceof Error?error.message:String(error);}
  const report={scope:'modern NodeLink isolated API; no Discord audio',version,image,checks,seekEvidence,seekWireProbes,seekMetadataProbe,passed:!failure,...(failure?{error:failure}:{})};
  await fs.mkdir('.runtime/extensions',{recursive:true});
  await fs.writeFile('.runtime/extensions/modern-report.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
  if(!report.passed)process.exitCode=1;
})().catch(error=>{console.error(error.message);process.exitCode=1;});
