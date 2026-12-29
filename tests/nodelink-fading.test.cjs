const test=require('node:test'),assert=require('node:assert/strict');
const {createPlayer,deferred}=require('./helpers/player.cjs');
const {BackendDetector}=require('../dist');
const {preparePlayerUpdate}=require('../dist/src/backends/ProtocolContracts');
const {projectAdvancedAudio}=require('../dist/src/players/AdvancedAudioRecovery');

const config={enabled:true,trackStart:{type:'tape',duration:500,curve:'sinusoidal'},
    trackEnd:{type:'scratch',duration:250,curve:'backspin'},trackStop:{type:'scratch',duration:100,curve:'stop'},
    seek:{type:'both',duration:150,curve:'linear'},pause:{type:'scratch',duration:200,curve:'wash'},
    resume:{type:'tape',duration:200,curve:'exponential'},ducking:{enabled:true,targetVolume:0.3,duration:500,curve:'linear'}};

test('native fading sends tape, scratch, pause, resume and ducking on the existing player update route',async t=>{
    const {node,player,requests}=createPlayer(t);
    node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
    const input=structuredClone(config);
    const result=await player.setFading(input);
    assert.equal(result,player);assert.deepEqual(requests.at(-1).payload.fading,config);
    input.pause.duration=900;
    const payload={};projectAdvancedAudio(payload,node,{fading:config});
    assert.deepEqual(payload.fading,config);assert.notEqual(payload.fading,config);
    const suspended=[];
    const target={isNodeLink:false,backend:BackendDetector.detect({version:{semver:'4.3.0'}})};
    const fallback={};projectAdvancedAudio(fallback,target,{fading:config},suspended);
    assert.deepEqual(fallback,{});assert.deepEqual(suspended,['fading']);
    await player.clearFading();
    assert.deepEqual(requests.at(-1).payload.fading,{enabled:false});
});

test('native fading contract rejects malformed fields before any request',async t=>{
    const {node,player,requests}=createPlayer(t);
    node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
    for(const fading of [null,{enabled:'yes'},{pause:{duration:-1}},{resume:{duration:Infinity}},
        {trackStart:{type:'unsupported'}},{trackEnd:{type:'scratch',curve:'invalid'}},
        {ducking:{targetVolume:1.01}},{ducking:{enabled:'true'}}]){
        await assert.rejects(player.setFading(fading),TypeError);
        assert.throws(()=>preparePlayerUpdate('nodelink',{fading}),TypeError);
    }
    assert.equal(requests.length,0);
});

test('legacy fading and direct typed native updates keep the same route and backend boundary',()=>{
    const legacy={fading:{enabled:true,trackStart:{duration:100,curve:'linear'},ducking:{duration:200}}};
    assert.deepEqual(preparePlayerUpdate('nodelink',legacy),legacy);
    const native={fading:config};
    assert.deepEqual(preparePlayerUpdate('nodelink',native),native);
    assert.throws(()=>preparePlayerUpdate('lavalink',native),{code:'FEATURE_UNAVAILABLE'});
    assert.throws(()=>preparePlayerUpdate('nodelink',native,undefined,feature=>feature==='fading'),{code:'FEATURE_UNAVAILABLE'});
});


test('remembered native controls are detached and acknowledged only in the current session',async t=>{
 const {node,player,requests}=createPlayer(t);
 node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 node.sessionId='original';
 await player.setFading(config);await player.setLoudnessNormalizer(false);await player.updatePlayer({ducking:true});
 const intent=player.getNativeAudioPreferences();
 assert.deepEqual(intent,{fading:config,loudnessNormalizer:false,ducking:true});
 intent.fading.pause.duration=987;
 assert.equal(player.getNativeAudioPreferences().fading.pause.duration,200);
 for(const feature of ['fading','loudnessNormalizer','ducking']) assert.equal(player.getNativeAudioApplicationStatus(feature),'acknowledged');
 node.sessionId='new';
 for(const feature of ['fading','loudnessNormalizer','ducking']) assert.equal(player.getNativeAudioApplicationStatus(feature),'unconfirmed');
 await player.updatePlayer({fading:{enabled:false},loudnessNormalizer:true,ducking:false});
 assert.deepEqual(player.getNativeAudioPreferences(),{fading:{enabled:false},loudnessNormalizer:true,ducking:false});
 const original=node.rest.updatePlayer;
 node.rest.updatePlayer=async()=>{throw Error('ambiguous write');};
 await assert.rejects(player.setLoudnessNormalizer(false),/ambiguous write/);
 assert.equal(player.getNativeAudioPreferences().loudnessNormalizer,true);
 assert.equal(player.getNativeAudioApplicationStatus('loudnessNormalizer'),'unconfirmed');
 assert.equal(player.getNativeAudioApplicationStatus('fading'),'acknowledged');
 node.rest.updatePlayer=original;
 const count=requests.length;
 await assert.rejects(player.updatePlayer({loudnessNormalizer:'true'}),TypeError);
 assert.equal(requests.length,count);
});

test('fading canonicalization preserves native options without runtime or arbitrary metadata',()=>{
 const {normalizeNodeLinkFading}=require('../dist/src/backends/NodeLinkFading');
 const input={...config,serverRuntime:'omit',pause:{...config.pause,runtime:'omit'},ducking:{...config.ducking,secret:'omit'}};
 assert.deepEqual(normalizeNodeLinkFading(input),config);
 assert.notEqual(normalizeNodeLinkFading(input).pause,input.pause);
});


test('raw fading acknowledgement uses detached dispatched configuration',async t=>{
 const {node,player}=createPlayer(t);
 node.isNodeLink=true;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 const entered=deferred(),release=deferred();
 node.rest.updatePlayer=async(_id,payload)=>{entered.resolve();await release.promise;return payload;};
 const input={fading:{enabled:true,pause:{duration:100,type:'tape'}}};
 const pending=player.updatePlayer(input);
 await entered.promise;input.fading.pause.duration=900;release.resolve();await pending;
 assert.deepEqual(player.getNativeAudioPreferences().fading,{enabled:true,pause:{duration:100,type:'tape'}});
 assert.equal(player.getNativeAudioApplicationStatus('fading'),'acknowledged');
});
