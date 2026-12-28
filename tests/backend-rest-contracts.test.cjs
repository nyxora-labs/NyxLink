const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{once}=require('node:events');
const {BackendDetector}=require('../dist'),{createPlayer}=require('./helpers/player.cjs');
test('typed backend info and stream metadata use validated isolated transports',async t=>{
 const {node}=createPlayer(t),calls=[];
 let info={version:{semver:'3.10.0'},sourceManagers:['youtube'],filters:['volume'],plugins:[{name:'example',version:'1',path:'/private/path'}],node:'v24.0.0',sourceHealth:{enabled:true}};
 let stream={url:'https://example.com/audio?token=fixture',protocol:'https',format:{itag:251},isEncrypted:false,additionalData:{a:1}},status=200;
 const server=http.createServer((req,res)=>{calls.push(req.url);const isInfo=req.url==='/v4/info';res.writeHead(isInfo?200:status,{'content-type':'application/json',IamNodelink:'true'});res.end(JSON.stringify(isInfo?info:stream));});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 node.port=server.address().port;node.backend=BackendDetector.detect(info,{IamNodelink:'true'});node.isNodeLink=true;
 const snapshot=await node.rest.getBackendInfo();
 assert.deepEqual(snapshot,{kind:'nodelink',version:'3.10.0',protocolVersion:4,runtime:'v24.0.0',sourceManagers:['youtube'],filters:['volume'],plugins:[{name:'example',version:'1'}],sourceHealthEnabled:true});
 assert.equal(JSON.stringify(snapshot).includes('/private/path'),false);
 assert.deepEqual(await node.rest.getNodeLinkTrackStreamInfo('a+b',{itag:251}),stream);
 assert.deepEqual(calls,['/v4/info','/v4/trackstream?encodedTrack=a%2Bb&itag=251']);
 await assert.rejects(node.rest.getNodeLinkTrackStreamInfo('a',{itag:-1}),TypeError);
 stream={url:42};await assert.rejects(node.rest.getNodeLinkTrackStreamInfo('a'),{code:'INVALID_PROTOCOL_RESPONSE'});
 status=500;stream={message:'private-provider-url'};await assert.rejects(node.rest.getNodeLinkTrackStreamInfo('a'),e=>e.statusCode===500&&!JSON.stringify(e).includes('private-provider-url'));
 status=404;stream={message:'The requested route was not found.'};await assert.rejects(node.rest.getNodeLinkTrackStreamInfo('a'),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(node.backend.featureStatus('trackstream'),'unavailable');
});

test('NodeLink metrics supports separate credentials and ignores optional service failures for playback health',async t=>{
 const {node}=createPlayer(t),calls=[];
 let status=200,type='text/plain; version=0.0.4',body='fixture_metric 1\n';
 const server=http.createServer((req,res)=>{calls.push([req.url,req.headers.authorization]);res.writeHead(status,{'content-type':type});res.end(body);});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 node.port=server.address().port;node.secure=false;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 const local={allowLoopbackHttp:true};
 await assert.rejects(node.rest.getNodeLinkMetrics(),/HTTPS/);
 assert.equal(await node.rest.getNodeLinkMetrics({...local,authorization:{type:'bearer',token:'fixture'}}),body);
 assert.equal(await node.rest.getNodeLinkMetrics({...local,authorization:{type:'basic',username:'user',password:'pass'}}),body);
 assert.equal(await node.rest.getNodeLinkMetrics({...local,authorization:{type:'raw',password:'fixture'}}),body);
 assert.equal(await node.rest.getNodeLinkMetrics(local),body);
 assert.deepEqual(calls,[['/v4/metrics','Bearer fixture'],['/v4/metrics','Basic dXNlcjpwYXNz'],['/v4/metrics','fixture'],['/v4/metrics','test-only']]);
 await assert.rejects(node.rest.getNodeLinkMetrics({...local,authorization:{type:'bearer',token:'bad token'}}),TypeError);
 type='application/json';body='{}';await assert.rejects(node.rest.getNodeLinkMetrics(local),{code:'INVALID_PROTOCOL_RESPONSE'});
 status=503;body='{"message":"private fixture"}';await assert.rejects(node.rest.getNodeLinkMetrics(local),e=>e.statusCode===503&&!JSON.stringify(e).includes('private fixture'));
 assert.equal(node.backend.featureStatus('metrics'),'available');
 status=404;await assert.rejects(node.rest.getNodeLinkMetrics(local),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(node.backend.featureStatus('metrics'),'unavailable');
});

test('native connection diagnostics and encoding validate wire shapes',async t=>{
 const {node}=createPlayer(t),calls=[];
 let connection={status:'disabled',metrics:null,reason:'connection_manager_unavailable_in_this_process'};
 let batch=['YQ==','Yg=='];
 const server=http.createServer(async(req,res)=>{
  let raw='';for await(const c of req)raw+=c;calls.push([req.method,req.url,raw]);
  res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify(req.url.startsWith('/v4/connection')?connection:req.url.startsWith('/v4/encodedtracks')?batch:'YQ=='));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 node.port=server.address().port;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 assert.deepEqual(await node.rest.getNodeLinkConnectionSnapshot(),connection);
 connection={status:'good',metrics:{timestamp:10,network:{isConnected:true,connectionType:'wifi',ipAddress:'private'},ping:{alive:true,packetLoss:0,host:'private'}}};
 assert.deepEqual(await node.rest.getNodeLinkConnectionSnapshot(),{status:'good',metrics:{timestamp:10,network:{isConnected:true,connectionType:'wifi'},ping:{alive:true,packetLoss:0}}});
 connection.metrics.ping.packetLoss=101;await assert.rejects(node.rest.getNodeLinkConnectionSnapshot(),{code:'INVALID_PROTOCOL_RESPONSE'});
 const input={title:'fixture',author:'artist',length:100,identifier:'id',isStream:false,uri:null,artworkUrl:null,isrc:null,sourceName:'youtube',position:0,details:[null,'a']};
 await assert.rejects(node.rest.encodeNodeLinkTrack({...input,details:undefined}),TypeError);
 assert.equal(await node.rest.encodeNodeLinkTrack(input),'YQ==');
 assert.deepEqual(JSON.parse(new URL(calls[3][1],'http://localhost').searchParams.get('track')),input);
 assert.deepEqual(await node.rest.encodeNodeLinkTracks([input,input]),batch);
 assert.deepEqual(JSON.parse(calls[4][2]),[input,input]);
 batch=['YQ=='];await assert.rejects(node.rest.encodeNodeLinkTracks([input,input]),{code:'INVALID_PROTOCOL_RESPONSE'});
});

test('native lyrics envelopes preserve provider metadata, distinguish errors and reject malformed responses before capability observation',async t=>{
 const {node}=createPlayer(t),calls=[];
 let status=200,body={loadType:'lyrics',data:{synced:true,kind:'lyrics',provider:'fixture',lines:[{text:'test phrase',time:0,duration:100,alternatives:[{kind:'translation',text:'fixture text'}]}],custom:{revision:1}}};
 const server=http.createServer((req,res)=>{calls.push([req.method,req.url]);res.writeHead(status,{'content-type':'application/json'});res.end(status===204?'':JSON.stringify(body));});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 node.port=server.address().port;node.sessionId='lyrics-fixture';node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 const valid=body;
 body={loadType:'lyrics',data:{lines:[{text:42}]}};
 await assert.rejects(node.rest.loadLyrics('fixture'),{code:'INVALID_PROTOCOL_RESPONSE'});
 assert.equal(node.backend.featureStatus('lyrics'),'unknown');
 body=valid;
 assert.deepEqual(await node.rest.loadLyrics('a+b',{type:'captions',lang:'es'}),valid);
 assert.equal(new URL(calls.at(-1)[1],'http://localhost').searchParams.get('type'),'onlyCaptions');
 body={loadType:'lyrics',data:{lyricsfile:'fixture: true'}};
 assert.deepEqual(await node.rest.loadLyrics('fixture'),body);
 body={loadType:'empty',data:{}};assert.deepEqual(await node.rest.loadLyrics('fixture'),body);
 body={loadType:'error',data:{message:'fixture provider unavailable',severity:'common'}};
 assert.deepEqual(await node.rest.loadLyrics('fixture'),body);
 assert.equal(node.backend.featureStatus('lyrics'),'available');
 for(const invalid of [{loadType:'unexpected',data:{}},{loadType:'empty',data:[]},{loadType:'lyrics',data:{synced:42}},{loadType:'error',data:{message:42}}]){
  body=invalid;await assert.rejects(node.rest.loadLyrics('fixture'),{code:'INVALID_PROTOCOL_RESPONSE'});
 }
 body=[];assert.deepEqual(await node.rest.getNodeLinkChapters('fixture'),[]);
 body={loadType:'empty',data:{}};assert.deepEqual(await node.rest.getNodeLinkMeaning('fixture','es'),body);
 body={loadType:'meaning',data:{summary:'fixture explanation'}};assert.deepEqual(await node.rest.getNodeLinkMeaning('fixture'),body);
 body={loadType:'error',data:{message:'fixture'}};status=500;
 await assert.rejects(node.rest.getNodeLinkMeaning('fixture'),{statusCode:500});
 assert.equal(node.backend.featureStatus('meaning'),'available');
 status=204;
 const guild='923456789012345678';
 await node.rest.subscribeLyrics(guild,false);
 assert.equal(new URL(calls.at(-1)[1],'http://localhost').searchParams.get('skipTrackSource'),'false');
 await node.rest.unsubscribeLyrics(guild);
 const count=calls.length;await assert.rejects(node.rest.subscribeLyrics(guild,'invalid'),TypeError);assert.equal(calls.length,count);
});
