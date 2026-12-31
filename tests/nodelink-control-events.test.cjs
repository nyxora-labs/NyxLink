const test=require('node:test'),assert=require('node:assert/strict');
const {readNodeLinkControlEvent,NodeLinkAdapter,BackendDetector}=require('../dist');
const {createPlayer,createTrack}=require('./helpers/player.cjs');
const {playbackGuard}=require('../dist/src/players/PlaybackGuard');
const guildId='123456789012345678';
const event=(type,body={})=>({op:'event',type,guildId,...body});
test('released control events project signed seek displacement and no credentials',()=>{
 const voice={sessionId:'secret-session',token:'secret-token',endpoint:'private-endpoint',channelId:'223456789012345678'};
 assert.deepEqual(readNodeLinkControlEvent(event('SeekEvent',{position:2000,duration:-5000})),{kind:'seek',guildId,positionMs:2000,deltaMs:-5000});
 assert.deepEqual(readNodeLinkControlEvent(event('PlayerReconnectingEvent',{voice})),{kind:'reconnecting',guildId});
 assert.deepEqual(readNodeLinkControlEvent(event('PlayerConnectedEvent',{voice})),{kind:'connected',guildId});
 assert.deepEqual(readNodeLinkControlEvent(event('PlayerCreatedEvent',{player:{guildId,volume:65,paused:false,state:{connected:true},voice}})),{kind:'created',guildId,volume:65,paused:false,connected:true});
 for(const invalid of [event('SeekEvent',{position:-1,duration:5}),event('SeekEvent',{position:1,duration:NaN}),event('VolumeChangedEvent',{volume:1001}),event('PauseEvent',{paused:'true'}),event('PlayerCreatedEvent',{player:{guildId:'other'}}),event('PlayerConnectedEvent',{voice:[]}),{...event('PlayerDestroyedEvent'),guildId:'bad'}]) assert.equal(readNodeLinkControlEvent(invalid),undefined);
});
test('native typed observation is emitted independently of legacy raw payload and only by pinned NodeLink',async t=>{
 const {node,player,manager}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());
 player.current=createTrack('fixture');const typed=[],legacy=[];
 manager.on('nodeLinkControlEvent',(_p,payload)=>typed.push(payload));
 manager.on('playerSeek',(_p,position,payload)=>legacy.push(payload));
 const emit=(type,body)=>node.message({data:JSON.stringify(event(type,body))});
 await emit('SeekEvent',{position:2000,duration:-5000});
 assert.equal(player.current.position,2000);assert.equal(typed[0].deltaMs,-5000);assert.equal(legacy[0].duration,-5000);
 await emit('VolumeChangedEvent',{volume:42});assert.equal(player.volume,42);assert.equal(typed[1].volume,42);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 await emit('VolumeChangedEvent',{volume:77});await emit('PauseEvent',{paused:true});
 assert.equal(player.volume,42);assert.equal(player.paused,false);assert.equal(typed.length,2);
 let destroys=0;player.destroy=async()=>{destroys++;};
 await emit('PlayerDestroyedEvent',{});assert.equal(destroys,0);
});
test('typed listener session rotation prevents stale local state mutation',async t=>{
 const {node,player,manager}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());node.sessionId='old-session';
 const original=player.volume;manager.on('nodeLinkControlEvent',()=>{node.sessionId='new-session';});
 await node.message({data:JSON.stringify(event('VolumeChangedEvent',{volume:33}))});
 assert.equal(player.volume,original);
});
test('remote destroy legacy listener cannot destroy a player after its intent changes',async t=>{
 const {node,player,manager}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());
 let destroys=0;player.destroy=async()=>{destroys++;};
 const dispose=manager.on('playerDestroyed',()=>playbackGuard(player).invalidate());
 await node.message({data:JSON.stringify(event('PlayerDestroyedEvent'))});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(destroys,0);
 dispose();
 await node.message({data:JSON.stringify(event('PlayerDestroyedEvent'))});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(destroys,1);
});
test('unknown and transitional connection status cannot force disconnection',async t=>{
 const {node,player}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());player.connected=true;
 const checks=[];player.voice.check=(connected)=>checks.push(connected);
 const send=(body)=>node.message({data:JSON.stringify(event('ConnectionStatusEvent',body))});
 await send({status:'reconnecting'});await send({status:'unexpected'});await send({status:'connected',connected:false});
 assert.equal(player.connected,true);assert.deepEqual(checks,[]);
 await send({status:'disconnected'});assert.equal(player.connected,false);assert.deepEqual(checks,[false]);
});

test('a NodeLink worker recovery notification cannot act on a known Lavalink node',async t=>{
 const {node,player}=createPlayer(t);node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 let effects=0;node.handleWorkerFailed=async()=>{effects++;};
 await node.message({data:JSON.stringify({op:'event',type:'WorkerFailedEvent',affectedGuilds:[player.guildId]})});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(effects,0);
});

test('raw observers changing playback intent cannot replay native control into the new intent',async t=>{
 const {node,player,manager}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());
 const initial=player.volume;let typed=0;
 manager.on('nodeRaw',()=>playbackGuard(player).invalidate());manager.on('nodeLinkControlEvent',()=>typed++);
 await node.message({data:JSON.stringify(event('VolumeChangedEvent',{volume:33}))});
 assert.equal(typed,0);assert.equal(player.volume,initial);
});

test('an unrecognized native event cannot emit an undefined typed control observation',async t=>{
 const {node,player,manager}=createPlayer(t);node.isNodeLink=true;node.backend=new NodeLinkAdapter('3.10.0',new Set());
 let typed=0;manager.on('nodeLinkControlEvent',()=>typed++);
 await node.message({data:JSON.stringify(event('UnknownFutureEvent'))});
 await node.message({data:JSON.stringify(event('SeekEvent',{position:100,duration:'invalid'}))});
 assert.equal(typed,0);
});
