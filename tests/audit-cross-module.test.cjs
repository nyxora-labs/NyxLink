const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {WebSocket} = require('../dist/src/services/WebSocket');
const {Structure} = require('../dist/src/Util');
const {Local} = require('../dist/src/database/Local');
const {Memory} = require('../dist/src/database/Memory');
const {createPlayer} = require('./helpers/player.cjs');

function fakeWs(t) {
  t.mock.method(WebSocket.prototype, 'connectNode', function () {
    this.connected = true;
    this.netSocket = {write() {}, destroy() {}};
  });
  const ws = new WebSocket('ws://127.0.0.1:2333');
  ws.on('error', () => {});
  t.after(() => ws.close());
  return ws;
}
for (const [label, bytes, code] of [
  ['unnegotiated RSV bit', Buffer.from([0xc1,1,0x61]),1002],
  ['masked server frame', Buffer.from([0x81,0x81,1,2,3,4,0x60]),1002],
  ['fragmented ping', Buffer.from([0x09,0]),1002],
  ['oversized ping', Buffer.concat([Buffer.from([0x89,126,0,126]),Buffer.alloc(126)]),1002],
  ['invalid UTF-8', Buffer.from([0x81,1,0xff]),1007],
  ['close payload of one byte', Buffer.from([0x88,1,0x03]),1002],
]) test('B01 websocket rejects '+label, t => {
  const ws = fakeWs(t); let close;
  ws.on('close', event => close=event);
  ws.handleData(bytes);
  assert.equal(close?.code,code);
});
test('B02 async event rejection is routed to existing error handler, process survives', () => {
  const p = spawnSync(process.execPath,['--unhandled-rejections=strict','-e',
    "const {EventEmitter}=require('./dist/src/Util');const e=new EventEmitter();e.on('error',()=>console.log('reported'));e.on('job',async()=>{throw Error('fixture async listener')});e.emit('job');setImmediate(()=>console.log('alive'))"
  ],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:5000});
  assert.equal(p.status,0,p.stderr);
  assert.match(p.stdout,/reported/);assert.match(p.stdout,/alive/);
});
test('B03 unregistered inherited structure names are rejected', () => {
  for (const key of ['constructor','toString','__proto__']) assert.throws(()=>Structure.get(key),/not registered/);
});
test('B04 local storage deletion is consistent before and after restart',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'nyx-audit-'));
  const manager={clientId:'audit',options:{database:{type:'local',options:{path:directory}}},emit(){}};
  const db=new Local();await db.init(manager);
  t.after(async()=>{await db.shutdown();await fs.rm(directory,{recursive:true,force:true});});
  await db.set('value',1);await db.set('value',undefined);
  const before={has:await db.has('value'),keys:await db.keys('value')};
  await db.shutdown();const reopened=new Local();await reopened.init(manager);
  const after={has:await reopened.has('value'),keys:await reopened.keys('value')};await reopened.shutdown();
  assert.deepEqual(before,after);
});
test('B04 memory storage has and keys agree after setting undefined',async()=>{
  const db=new Memory();await db.set('value',1);await db.set('value',undefined);
  assert.deepEqual({has:await db.has('value'),keys:await db.keys('value')},{has:false,keys:[]});
});
test('B05 extension abort callback cannot run dispose twice',async t=>{
  const {manager}=createPlayer(t);let nested, count=0;
  const remove=await manager.useExtension({name:'reentrant',setup(ctx){ctx.signal.addEventListener('abort',()=>{nested=manager.removeExtension('reentrant')});},dispose(){count++}});
  await remove();await nested;assert.equal(count,1);
});
test('B06 source filtering does not expose single-track success with no track',async t=>{
  const {manager}=createPlayer(t);
  delete manager.search;
  manager.options.sources.disabledSources=['http'];
  manager.resolveNativeSource=async()=>({loadType:'track',data:{encoded:'opaque',info:{title:'Song',author:'Artist',length:1000,identifier:'id',uri:'http://127.0.0.1/tone.wav',isStream:false,isSeekable:true,sourceName:'http',position:0},pluginInfo:{},userData:{}}});
  const result=await manager.search({query:'native'});
  assert.deepEqual({type:result.loadType,length:result.tracks.length},{type:'empty',length:0});
});

test('filter restoration preserves detached custom definitions and active named presets',async t=>{
  const {player,manager,node}=createPlayer(t);
  player.filters.define('custom-speed',{timescale:{speed:1.3}}).enable('custom-speed').setVolume(.6);
  const snapshot=player.filters.toJSON(), expected=player.filters.toPayload();
  await manager.database.flush();
  const {Player}=require('../dist');
  const restored=new Player(manager,node,{guildId:'123456789012345679',voiceChannelId:player.voiceChannelId,filters:snapshot});
  t.after(()=>restored.stopHealthCheck());
  snapshot.customDefinitions[0][1].timescale.speed=9;
  assert.deepEqual(restored.filters.toPayload(),expected);
  assert.equal(restored.filters.isActive('custom-speed'),true);
});
test('websocket accepts valid fragmented UTF-8 split across frame boundaries', t=>{
  const ws=fakeWs(t);let message;
  ws.on('message',event=>message=event.data);
  ws.handleData(Buffer.from([0x01,1,0xc3]));
  ws.handleData(Buffer.from([0x80,1,0xa9]));
  assert.equal(message,'é');assert.equal(ws.readyState,1);
});
test('manager async rejection cannot prevent a later observer',async t=>{
  const {manager}=createPlayer(t);let second=0,reported=0;
  manager.on('debug',message=>{if(message.includes('observer failed'))reported++});
  manager.on('playerChangedVolume',async()=>{throw Error('observer')});
  manager.on('playerChangedVolume',()=>second++);
  manager.emit('playerChangedVolume',manager.players.all[0],100,70);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual({second,reported},{second:1,reported:1});
});
