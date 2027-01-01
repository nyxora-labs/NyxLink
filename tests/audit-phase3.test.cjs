const test=require('node:test');
const assert=require('node:assert/strict');
const { createPlayer, createTrack, deferred }=require('./helpers/player.cjs');
const { Rest, LavalinkAdapter, NodeLinkAdapter }=require('../dist');
const http=require('node:http');
const {once}=require('node:events');
const id=t=>t.encoded;

test('A01: rejected positional skip preserves the existing selection if queue fills during PATCH', {timeout:2000}, async t=>{
  const {player,node,manager}=createPlayer(t);
  manager.options.queue={maxSize:3,allowDuplicates:false};
  player.current=createTrack('playing');player.playing=true;
  const [a,b,c,d]=['a','b','c','d'].map(createTrack);
  player.queue.add([a,b,c]);
  const entered=deferred(), release=deferred();
  node.rest.updatePlayer=async()=>{entered.resolve();await release.promise;return null};
  const result=player.skip(1);await entered.promise;
  player.queue.add(d);release.resolve();
  assert.equal(await result,false);
  assert.deepEqual(player.queue.all.map(id),[a,b,c,d].map(id));
});
for(const [name, Adapter] of [['lavalink', LavalinkAdapter],['nodelink', NodeLinkAdapter]]){
  async function fixture(t){
    const ctx=createPlayer(t);const {node,player}=ctx;
    let response={};const server=http.createServer((_req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(response));});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r))});
    node.port=server.address().port;node.sessionId='fixture-session';node.secure=false;
    node.isNodeLink=name==='nodelink';node.backend=new Adapter(node); node.rest=new Rest(node);
    const current=createTrack('active');player.current=current;player.playing=true;
    return {...ctx,current,respond:r=>response=r};
  }
  test('A02 '+name+': stop cannot report success if backend explicitly reports the active track',async t=>{
    const {player,current,respond}=await fixture(t);
    respond({guildId:player.guildId,track:current.toJSON(),paused:false});
    const result=await player.stop().then(()=>({ok:true}),e=>({ok:false,message:e.message}));
    assert.deepEqual({ok:result.ok,playing:player.playing,track:player.current?.encoded},{ok:false,playing:true,track:current.encoded});
  });
  test('A03 '+name+': awaited volume must not claim an unacknowledged value',async t=>{
    const {player,respond}=await fixture(t);respond({guildId:player.guildId,volume:100});
    const result=await player.setVolumeAsync(60).then(()=>({ok:true}),e=>({ok:false,message:e.message}));
    assert.deepEqual({ok:result.ok,volume:player.volume},{ok:false,volume:100});
  });
}
test('A04: debug listener cannot prevent destruction and persisted record cleanup',async t=>{
  const {player,manager,node}=createPlayer(t);player.current=createTrack('active');player.playing=true;
  await player.updateData('current',player.current.toJSON());
  let deletes=0;node.rest.destroyPlayer=async()=>{deletes++;return null};
  const listener=message=>{if(message.includes('Player#destroy'))throw Error('logger failure')};
  manager.on('debug',listener);let result;
  try { result=await player.destroy('test').then(()=>true,()=>false); } finally {manager.off('debug',listener)}
  await manager.database.flush();
  assert.deepEqual({result,deletes,playing:player.playing,current:player.current?.encoded??null,stored:await manager.database.has('players.'+player.guildId)},{result:true,deletes:1,playing:false,current:null,stored:false});
});
test('A05: a debug exception cannot strand a partially added queue without persistence',async t=>{
  const {player,manager}=createPlayer(t); manager.options.queue={maxSize:1};
  const a=createTrack('a'),b=createTrack('b');
  const listener=msg=>{if(msg.includes('Max queue size'))throw Error('logger failure')};
  manager.on('debug',listener);let result;
  try { result=(()=>{try {player.queue.add([a,b]);return true} catch{return false}})() }finally{manager.off('debug',listener)}
  await manager.database.flush();
  const stored=await manager.database.get('players.'+player.guildId+'.queue');
  assert.deepEqual({result,queue:player.queue.size,stored:stored?.length??0},{result:true,queue:1,stored:1});
});
test('A06: resume must recover from a throw in its initial debug listener',async t=>{
  const {player,manager,requests}=createPlayer(t);player.current=createTrack('active');player.paused=true;
  const listener=msg=>{if(msg.includes('Sending resume request'))throw Error('logger failure')};
  manager.on('debug',listener);try{await player.resume().catch(()=>{})}finally{manager.off('debug',listener)}
  await player.resume();assert.deepEqual({paused:player.paused,requests:requests.filter(r=>r.payload.paused===false).length},{paused:false,requests:1});
});
test('A07: synchronous volume event throw does not create local/backend divergence',async t=>{
  const {player,manager,requests}=createPlayer(t);
  const listener=()=>{throw Error('observer failure')};manager.on('playerChangedVolume',listener);
  try{player.setVolume(40)}catch{}finally{manager.off('playerChangedVolume',listener)}
  await player.commands.enqueue(()=>Promise.resolve());await manager.database.flush();
  const stored=await manager.database.get('players.'+player.guildId+'.volume');
  assert.deepEqual({local:player.volume,backend:requests.at(-1)?.payload.volume??100,stored:stored??100},{local:40,backend:40,stored:40});
});
test('A08: autoplay event throw does not create local/persisted divergence',async t=>{
  const {player,manager}=createPlayer(t);await player.updateData('autoPlay',true);
  const listener=()=>{throw Error('observer failure')};manager.on('playerAutoPlaySet',listener);
  try{player.setAutoPlay(false)}catch{}finally{manager.off('playerAutoPlaySet',listener)}
  await manager.database.flush();assert.deepEqual({local:player.autoPlay,stored:await manager.database.get('players.'+player.guildId+'.autoPlay')},{local:false,stored:false});
});
const {resumeSessionPlayers}=require('../dist/src/nodes/SessionRecovery');
test('A09: resumed existing player reconciles backend volume and persists position and pause',async t=>{
  const {player,node,manager}=createPlayer(t);const current=createTrack('session-track');player.current=current;player.playing=true;
  await player.updateData('current',current.toJSON());await player.updateData('volume',100);await player.updateData('paused',false);
  node.rest.getPlayers=async()=>[{guildId:player.guildId,track:current.toJSON(),volume:60,paused:true,state:{position:42000}}];
  let resumed=0;manager.on('playerResumed',()=>resumed++);
  await resumeSessionPlayers(node);await manager.database.flush();
  const stored=await manager.database.get('players.'+player.guildId);
  assert.deepEqual({resumed,localVolume:player.volume,volume:stored.volume,localPaused:player.paused,paused:stored.paused,localPosition:player.current.position,position:stored.current.info.position},{resumed:1,localVolume:60,volume:60,localPaused:true,paused:true,localPosition:42000,position:42000});
});
test('A10: a persisted filter snapshot survives player reconstruction during session resume',async t=>{
  const {player,node,manager}=createPlayer(t);
  const current=createTrack('session-track');player.current=current;player.filters.setVolume(.75).enable('nightcore');
  await player.updateData('current',current.toJSON());await player.updateData('guildId',player.guildId);await player.updateData('voiceChannelId',player.voiceChannelId);await player.updateData('node',node.identifier);
  const expected=player.filters.toPayload();await manager.database.flush();
  manager.players.players.delete(player.guildId);
  t.mock.method(player.constructor.prototype,'connect',async function(){return this});
  node.rest.getPlayers=async()=>[{guildId:player.guildId,track:current.toJSON(),volume:100,paused:false,state:{position:12000}}];
  await resumeSessionPlayers(node);
  const restored=manager.players.get(player.guildId);assert.ok(restored,'player was restored');
  t.after(()=>restored.stopHealthCheck());
  assert.deepEqual(restored.filters.toPayload(),expected);
});
test('A11: an earlier playerDestroyed listener must not leak an active VoiceReceiver socket',async t=>{
  const {VoiceReceiver}=require('../dist/src/entities/VoiceReceiver');
  const {WebSocket}=require('../dist/src/services/WebSocket');
  const {manager,node,player}=createPlayer(t);manager.clientId='423456789012345678';node.isNodeLink=true;
  let closed=0;
  t.mock.method(WebSocket.prototype,'connectNode',function(){this.netSocket={write(){},destroy(){closed++}};this.connected=true});
  const listener=()=>{throw Error('observer failure')};
  manager.on('playerDestroyed',listener);const receiver=new VoiceReceiver(node,player.guildId);receiver.connect();
  t.after(()=>receiver.close());
  try{await player.destroy('test').catch(()=>{})} finally{manager.off('playerDestroyed',listener)}
  assert.deepEqual({socketOpen:!!receiver.ws,closed,registered:manager.players.has(player.guildId)},{socketOpen:false,closed:1,registered:false});
});
test('A12: NaN volume is rejected at public PlayerManager.create boundary',async t=>{
  const {player,manager,node}=createPlayer(t);const guildId='123456789012345679';
  try{
    assert.throws(()=>manager.players.create({guildId,voiceChannelId:player.voiceChannelId,node:node.identifier,volume:NaN}),/volume/i);
  }finally{
    const created=manager.players.get(guildId);if(created){created.stopHealthCheck();await created.destroy('fixture')}
  }
});
