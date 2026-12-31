const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{once}=require('node:events');
const {BackendDetector}=require('../dist');
const {createPlayer,createTrack,deferred}=require('./helpers/player.cjs');
const {readBackendPlayerSnapshot}=require('../dist/src/backends/BackendPlayerSnapshot');
const {preparePartialSessionPatch}=require('../dist/src/backends/ReleasedApiContracts');
const guild='123456789012345678';

function playerRow(track=null){
 return {guildId:guild,track,volume:100,paused:false,state:{time:100,position:0,connected:false,ping:-1},
 filters:{filters:{equalizer:{bands:[{band:1,gain:0.2}],transition:{durationMs:500}},pluginFilters:{private:'fixture'}}},
 voice:{token:'private-token',sessionId:'private-session',endpoint:'private-endpoint',channelId:null},loudnessNormalizer:false};
}
test('strict backend snapshot supports native null track and excludes credentials, opaque encodings and animation metadata',()=>{
 const raw=playerRow(createTrack('fixture').toJSON());
 raw.track.userData={private:'user-secret'};
 const value=readBackendPlayerSnapshot('nodelink',raw,guild);
 assert.equal(value.track.identifier,raw.track.info.identifier);
 assert.equal(value.voiceChannelId,null);
 assert.equal(value.loudnessNormalizer,false);
 assert.deepEqual(value.filters,{equalizer:[{band:1,gain:0.2}]});
 assert.equal(JSON.stringify(value).includes('private-'),false);
 assert.equal(Object.hasOwn(value.track,'encoded'),false);
 assert.equal(readBackendPlayerSnapshot('lavalink',playerRow()).track,null);
 assert.throws(()=>readBackendPlayerSnapshot('nodelink',{...raw,state:{...raw.state,ping:'bad'}}),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.throws(()=>readBackendPlayerSnapshot('nodelink',raw,'123456789012345679'),{code:'INVALID_PROTOCOL_RESPONSE'});
});
test('partial session PATCH preserves omissions, strict Lavalink integers and native NodeLink fractional seconds',()=>{
 assert.deepEqual(preparePartialSessionPatch('lavalink',{resuming:false}),{resuming:false});
 assert.deepEqual(preparePartialSessionPatch('lavalink',{}),{});
 assert.deepEqual(preparePartialSessionPatch('nodelink',{timeout:0.25}),{timeout:0.25});
 assert.deepEqual(preparePartialSessionPatch('nodelink',{timeout:0}),{timeout:0});
 for(const timeout of [0,0.25,1.5])assert.throws(()=>preparePartialSessionPatch('lavalink',{timeout}),RangeError);
 for(const value of [null,[],{resuming:'true'},{timeout:Infinity},{timeout:-1},{extra:true}])assert.throws(()=>preparePartialSessionPatch('nodelink',value),TypeError);
});
test('strict REST session patch and player observations use exact native paths and reject conflicting acknowledgements',async t=>{
 const {node}=createPlayer(t);const calls=[];let status=200,config={resuming:true,timeout:60},rows=[playerRow()],conflict=false;
 const server=http.createServer(async(req,res)=>{let parts=[];for await(const p of req)parts.push(p);const body=parts.length?JSON.parse(Buffer.concat(parts).toString()):undefined;calls.push([req.method,req.url,body]);let result;
 if(req.method==='PATCH'){if(!conflict)config={...config,...body};result=config;}else result=req.url.endsWith('/players')?rows:rows[0];
 res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(result));});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 node.port=server.address().port;node.sessionId='fixture-session';node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 assert.deepEqual(await node.rest.patchSession({resuming:false}),{resuming:false,timeout:60});assert.deepEqual(calls[0],['PATCH','/v4/sessions/fixture-session',{resuming:false}]);
 assert.deepEqual(await node.rest.patchSession({}),{resuming:false,timeout:60});
 assert.equal((await node.rest.getPlayerSnapshot(guild)).track,null);
 assert.equal((await node.rest.getPlayerSnapshots()).length,1);
 rows.push(playerRow());await assert.rejects(node.rest.getPlayerSnapshots(),{code:'INVALID_PROTOCOL_RESPONSE'});rows.pop();
 conflict=true;await assert.rejects(node.rest.patchSession({timeout:30}),{code:'INVALID_PROTOCOL_RESPONSE'});
 node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;conflict=false;
 assert.deepEqual(await node.rest.patchSession({timeout:0.25}),{resuming:false,timeout:0.25});
 status=404;await assert.rejects(node.rest.getPlayerSnapshot(guild),{statusCode:404});
});
test('late player reads and legacy session acknowledgements cannot cross a session replacement',async t=>{
 const {node}=createPlayer(t);let entered=deferred(),release=deferred();
 const server=http.createServer(async(req,res)=>{for await(const _ of req){}entered.resolve();await release.promise;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(req.method==='PATCH'?{resuming:true,timeout:60}:req.url.endsWith('/players')?[playerRow()]:playerRow()));});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{release.resolve();server.closeAllConnections();return new Promise(r=>server.close(r));});
 node.port=server.address().port;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 for(const run of [()=>node.rest.getPlayers(),()=>node.rest.getPlayer(guild),()=>node.rest.updateSession(true,60),()=>node.rest.getPlayerSnapshots(),()=>node.rest.patchSession({resuming:true})]){
  entered=deferred();release=deferred();node.sessionId='old-session';
  const pending=run(),rejected=assert.rejects(pending,{code:'PLAYER_OPERATION_CANCELLED'});
  await entered.promise;node.sessionId='new-session';release.resolve();await rejected;
 }
});

