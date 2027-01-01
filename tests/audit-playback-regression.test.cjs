const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayer, createTrack, deferred } = require('./helpers/player.cjs');
const { Rest, LavalinkAdapter, NodeLinkAdapter } = require('../dist');
const http = require('node:http');
const { once } = require('node:events');

async function start(c, track=createTrack('a'), position=0) {
  c.node.sessionId = 'fixture-session';
  c.node.updateRecommendations = async () => {};
  assert.equal(await c.player.play({track,position}),true);
  const request = c.requests.findLast(r=>r.payload.track?.encoded).payload.track;
  const wire = {...c.player.current.toJSON(),userData:request.userData};
  await c.node.handleTrackStart(c.player,{track:wire});
  return wire;
}
function playbackWire(c) {
  const request = c.requests.findLast(r=>r.payload.track?.encoded).payload.track;
  return {...c.player.current.toJSON(),userData:request.userData};
}

test('public unshift respects duplicate and queue size policies, and all is detached (P05/P06)', async t => {
  const { manager,player } = createPlayer(t);
  manager.options.queue.maxSize = 1;
  manager.options.queue.allowDuplicates = false;
  const a=createTrack('a'),b=createTrack('b');
  player.queue.unshift(a);
  player.queue.unshift(a);
  player.queue.unshift(b);
  player.queue.all.push(b);
  assert.deepEqual(player.queue.all,[a]);
  manager.options.queue.maxSize = 2;
  player.queue.unshift(a);
  assert.deepEqual(player.queue.all,[a]);
  player.queue.unshift(b);
  assert.deepEqual(player.queue.all,[b,a]);
});

test('explicit play and failed playback rollback preserve queued entries despite admission policy', async t => {
  const c = createPlayer(t);
  c.manager.options.queue.maxSize = 1;
  c.manager.options.queue.allowDuplicates = false;
  const pending = createTrack('pending'), requested = createTrack('requested');
  c.player.queue.add(pending);
  c.node.rest.updatePlayer = async () => { throw new Error('fixture failure'); };
  assert.equal(await c.player.play({track:requested}),false);
  assert.deepEqual(c.player.queue.all,[requested,pending]);
});

test('remove refuses an occupied node; empty nodes can be removed (P08)', async t => {
  const { manager,node,player } = createPlayer(t);
  assert.equal(manager.nodes.remove(node.identifier),false);
  assert.equal(node.destroyed,false);
  assert.equal(player.node,node);
  await player.destroy();
  assert.equal(manager.nodes.remove(node.identifier),true);
  assert.equal(node.destroyed,true);
});

test('finite track loop repeats exactly once and then finishes (N01)', async t => {
  const c=createPlayer(t);
  c.player.setAutoPlay(false);
  c.player.setLoop('track',1);
  const wire=await start(c);
  await c.node.handleTrackEnd(c.player,{reason:'finished',track:wire});
  const repeated=playbackWire(c);
  await c.node.handleTrackStart(c.player,{track:repeated});
  await c.node.handleTrackEnd(c.player,{reason:'finished',track:repeated});
  assert.equal(c.requests.filter(r=>r.payload.track?.encoded).length,2);
  assert.equal(c.player.loop,'off');
  assert.equal(c.player.current,null);
});

test('finite queue loop counts reinsertions; zero disables and invalid counts reject (N01)', async t => {
  const c=createPlayer(t);
  c.player.setAutoPlay(false);
  c.player.setLoop('queue',1);
  const wire=await start(c);
  await c.node.handleTrackEnd(c.player,{reason:'finished',track:wire});
  const repeated=playbackWire(c);
  await c.node.handleTrackStart(c.player,{track:repeated});
  await c.node.handleTrackEnd(c.player,{reason:'finished',track:repeated});
  assert.equal(c.requests.filter(r=>r.payload.track?.encoded).length,2);
  assert.equal(c.player.loop,'off');
  assert.equal(c.player.current,null);
  c.player.setLoop('track',0);
  assert.equal(c.player.loop,'off');
  for(const invalid of [-1,0.5,NaN,Infinity]) assert.throws(()=>c.player.setLoop('track',invalid),/Loop count/);
});

test('timed out queued resume never reaches backend (N04)', async t => {
  const c=createPlayer(t);
  c.player.paused=true;
  const hold=deferred();
  const blocking=c.player.commands.enqueue(()=>hold.promise);
  await assert.rejects(c.player.resume({timeout:10}),/Resume timed out/);
  hold.resolve();
  await blocking;
  await c.player.commands.enqueue(async()=>{});
  assert.equal(c.player.paused,true);
  assert.equal(c.requests.length,0);
});

test('TrackStart retains requested and persisted nonzero playback position (N05)', async t => {
  const c=createPlayer(t);
  await start(c,createTrack('position'),50000);
  await c.manager.database.flush();
  assert.equal(c.player.current.position,50000);
  assert.equal((await c.manager.database.get('players.'+c.player.guildId)).current.info.position,50000);
});

test('throwing triggered-play listener rolls back optimistic state and retains the track (N10)', async t => {
  const c=createPlayer(t);
  c.manager.on('playerTriggeredPlay',()=>{throw Error('broken observer');});
  assert.equal(await c.player.play({track:createTrack('a')}),false);
  assert.equal(c.player.playing,false);
  assert.equal(c.player.current,null);
  assert.equal(c.player.queue.first.encoded,'encoded-a');
  assert.equal(c.requests.length,0);
});

test('throwing queueAdd listener cannot block storage (N11)', async t => {
  const c=createPlayer(t);
  c.manager.on('queueAdd',()=>{throw Error('broken observer');});
  c.player.queue.add(createTrack('a'));
  await c.manager.database.flush();
  const data=await c.manager.database.get('players.'+c.player.guildId);
  assert.equal(c.player.queue.size,1);
  assert.equal(data.queue[0].encoded,'encoded-a');
});

test('throwing trackEnd listener cannot abort terminal dispatch or queueEnd (N12)', async t => {
  const c=createPlayer(t);
  c.player.setAutoPlay(false);
  const wire=await start(c);
  let reported=0;
  c.manager.on('nodeError',(_,error)=>{assert.match(error.message,/broken observer/);reported++;});
  c.manager.on('trackEnd',()=>{throw Error('broken observer');});
  const ended=new Promise(resolve=>c.manager.once('queueEnd',resolve));
  c.node.handleEvent(c.player,{type:'TrackEndEvent',reason:'finished',track:wire});
  await ended;
  assert.equal(c.player.current,null);
  assert.equal(reported,1);
});

for(const [name,Adapter,version] of [['lavalink',LavalinkAdapter,'4.3.0'],['nodelink',NodeLinkAdapter,'3.10.0']]) {
  test(`${name}: explicit contradictory HTTP ACKs do not report the requested seek or pause state (N13/N14)`,async t=>{
    const c=createPlayer(t);
    await start(c);
    c.node.backend=new Adapter(version);
    c.node.isNodeLink=name==='nodelink';
    const server=http.createServer((req,res)=>{
      let body='';
      req.on('data',chunk=>body+=chunk);
      req.on('end',()=>{
        const payload=JSON.parse(body);
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({guildId:c.player.guildId,...(payload.position!==undefined?{state:{position:42}}:{paused:false})}));
      });
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    c.node.port=server.address().port;
    c.node.rest=new Rest(c.node);
    await c.player.seek(50000);
    assert.equal(c.player.current.position,42);
    await assert.rejects(c.player.pause(),/did not acknowledge pause/);
    assert.equal(c.player.paused,false);
  });
}
