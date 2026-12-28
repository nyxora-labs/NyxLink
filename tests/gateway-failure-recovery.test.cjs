const test=require('node:test'),assert=require('node:assert/strict');
const {createPlayer,createTrack,deferred}=require('./helpers/player.cjs');
const {validTrackStuck,validTrackException,validVoiceClose}=require('../dist/src/backends/GatewayFailureContracts');
const guildId='123456789012345678';
const event=(type,body)=>({op:'event',guildId,type,...body});
const close=(code=4006)=>event('WebSocketClosedEvent',{code,reason:'fixture',byRemote:true});

test('failure contracts accept native variants and reject malformed action-driving fields',()=>{
 assert.equal(validTrackStuck({track:null,thresholdMs:0,reason:'fixture'}),true);
 assert.equal(validTrackException({exception:{severity:'fault',message:null,cause:'fixture',causeStackTrace:'fixture'}}),true);
 assert.equal(validVoiceClose(close(5001)),true);
 for(const malformed of [null,{}, {thresholdMs:-1},{thresholdMs:0.5},{thresholdMs:Infinity},{thresholdMs:1000,track:{}},{thresholdMs:1000,track:'encoded'}])assert.equal(validTrackStuck(malformed),false);
 for(const malformed of [null,{}, {exception:null},{exception:{severity:1}},{exception:{severity:'other'}},{exception:{severity:'fault',message:9}}])assert.equal(validTrackException(malformed),false);
 for(const malformed of [null,{}, {...close(),code:'4006'},{...close(),code:-1},{...close(),reason:4},{...close(),byRemote:'false'}])assert.equal(validVoiceClose(malformed),false);
});

test('malformed and explicitly trackless failure events cannot act on current music',async t=>{
 const {node,player,manager,requests}=createPlayer(t);
 player.current=createTrack('active');const observed=[];
 for(const name of ['trackStuck','trackException','socketClosed'])manager.on(name,()=>observed.push(name));
 for(const payload of [
   event('TrackExceptionEvent',{track:player.current.toJSON(),exception:null}),
   event('TrackStuckEvent',{track:player.current.toJSON(),thresholdMs:'1000'}),
   event('TrackExceptionEvent',{track:null,exception:{severity:'fault'}}),
   event('TrackStuckEvent',{track:null,thresholdMs:1000}),
   {...close(4004),byRemote:'true'},
   {...event('TrackExceptionEvent',{exception:{severity:'fault'}}),guildId:'123456789012345679'}
 ])node.handleEvent(player,payload);
 await new Promise(setImmediate);
 assert.deepEqual(observed,[]);assert.deepEqual(requests,[]);assert.equal(player.destroyed,false);
});

test('same-encoding stale failure cannot act and legacy listener cannot change validated severity',async t=>{
 const {node,player,manager,requests}=createPlayer(t);
 manager.options.trackHandling={...manager.options.trackHandling,autoSkipOnError:false};
 assert.equal(await player.play({track:createTrack('same')}),true);
 const old=requests.findLast(r=>r.payload.track?.encoded==='encoded-same').payload.track;
 assert.equal(await player.play({track:createTrack('same')}),true);
 const current=requests.findLast(r=>r.payload.track?.encoded==='encoded-same').payload.track;
 await node.handleTrackException(player,event('TrackExceptionEvent',{track:old,exception:{severity:'fault'}}));
 assert.equal(player.current.encoded,'encoded-same');
 manager.once('trackException',(_p,_track,exception)=>{exception.severity='fault';});
 await node.handleTrackException(player,event('TrackExceptionEvent',{track:current,exception:{severity:'common'}}));
 assert.equal(player.get('exceptionCount'),1);
 assert.equal(requests.some(r=>r.payload.track?.encoded===null),false);
});

test('track recovery cannot seek after synchronous node session replacement',async t=>{
 const {node,player,manager,requests}=createPlayer(t);
 player.current=createTrack('stuck');
 manager.once('trackStuck',()=>{node.sessionId='replacement';});
 await node.handleTrackStuck(player,event('TrackStuckEvent',{track:player.current.toJSON(),thresholdMs:1000}));
 assert.equal(requests.length,0);
});

test('a fault stop cannot emit queueEnd for a replacement requested while it is pending',async t=>{
 const {node,player,manager}=createPlayer(t);
 player.current=createTrack('before-fault');
 manager.options.trackHandling={...manager.options.trackHandling,autoSkipOnError:false};
 const entered=deferred(),release=deferred();
 let queueEnds=0;manager.on('queueEnd',()=>queueEnds++);
 const original=node.rest.updatePlayer.bind(node.rest);
 node.rest.updatePlayer=async(...args)=>{
   if(args[1].track?.encoded===null){entered.resolve();await release.promise;}
   return original(...args);
 };
 const failed=node.handleTrackException(player,event('TrackExceptionEvent',{track:player.current.toJSON(),exception:{severity:'fault'}}));
 await entered.promise;const replacing=player.play({track:createTrack('after-fault')});
 release.resolve();await failed;assert.equal(await replacing,true);
 assert.equal(player.current.encoded,'encoded-after-fault');assert.equal(queueEnds,0);
});

test('fatal close cannot destroy a player after the socketClosed listener rotates its session',async t=>{
 const {node,player,manager}=createPlayer(t);
 node.sessionId='original';let destroys=0;
 player.destroy=async()=>{destroys++;};
 manager.once('socketClosed',()=>{node.sessionId='replacement';});
 await node.handleWebSocketClosed(player,close(4004));
 assert.equal(destroys,0);
});

for(const rotation of ['backend-session','voice-credentials','none']){
 test('ordinary scheduled recovery fences '+rotation,async t=>{
   const {node,player,manager}=createPlayer(t);
   t.mock.timers.enable({apis:['setTimeout']});
   manager.options.voiceConnection={...manager.options.voiceConnection,autoReconnect:true,reconnectDelay:25,maxReconnectAttempts:5};
   player.set('userInitiatedConnect',true);node.sessionId='initial';
   let connects=0;player.connect=async()=>{connects++;return player;};
   await node.handleWebSocketClosed(player,close());
   if(rotation==='backend-session')node.sessionId='new-session';
   if(rotation==='voice-credentials')player.voice.token='new-token';
   t.mock.timers.tick(25);await Promise.resolve();await Promise.resolve();
   assert.equal(connects,rotation==='none'?1:0);
 });
}

test('rejected async failure recovery is contained at the gateway dispatch boundary',async t=>{
 const {node,player,manager}=createPlayer(t);
 player.current=createTrack('failed-recovery');
 manager.options.trackHandling={...manager.options.trackHandling,autoSkipOnError:false};
 player.stop=async()=>{throw new Error('fixture failure');};
 const debug=[];manager.on('debug',message=>debug.push(message));
 node.handleEvent(player,event('TrackExceptionEvent',{track:player.current.toJSON(),exception:{severity:'fault'}}));
 await new Promise(setImmediate);
 assert.ok(debug.some(message=>message.includes('trackException recovery rejected')));
});


test('a fresh close replaces an obsolete scheduled reconnect rather than being dropped',async t=>{
 const {node,player,manager}=createPlayer(t);
 t.mock.timers.enable({apis:['setTimeout']});
 manager.options.voiceConnection={...manager.options.voiceConnection,autoReconnect:true,reconnectDelay:25,maxReconnectAttempts:5};
 player.set('userInitiatedConnect',true);node.sessionId='initial';
 let connects=0;player.connect=async()=>{connects++;return player;};
 await node.handleWebSocketClosed(player,close());
 node.sessionId='replacement';
 await node.handleWebSocketClosed(player,close());
 t.mock.timers.tick(25);await Promise.resolve();await Promise.resolve();
 assert.equal(connects,1);
});
