const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{once}=require('node:events');
const {BackendDetector}=require('../dist'),{createPlayer}=require('./helpers/player.cjs');
const {readRoutePlannerSnapshot,routePlannerAddress}=require('../dist/src/backends/RoutePlannerContracts');
const native={class:'BalancingIpRoutePlanner',details:{ipBlock:{type:'Inet6Address',size:2},failingAddresses:[],strategy:'RotateOnBan',currentAddress:null,blockIndex:null,ipIndex:null}};
const lava={class:'RotatingNanoIpRoutePlanner',details:{ipBlock:{type:'Inet6Address',size:'1208925819614629174706176'},failingAddresses:[{failingAddress:'/192.0.2.1',failingTimestamp:123,failingTime:'fixture'}],blockIndex:'0',currentAddressIndex:'36792023813'}};

test('route planner projections preserve incompatible size units, null markers and arbitrary precision',()=>{
 const a=readRoutePlannerSnapshot('nodelink',200,native),b=readRoutePlannerSnapshot('lavalink',200,lava);
 assert.deepEqual(a,{backend:'nodelink',...native});
 assert.deepEqual(b,{backend:'lavalink',enabled:true,...lava});
 assert.notEqual(b.details.failingAddresses,lava.details.failingAddresses);
 assert.deepEqual(readRoutePlannerSnapshot('lavalink',204,null),{backend:'lavalink',enabled:false});
 for(const [backend,status,value] of [['lavalink',200,null],['nodelink',204,null],['lavalink',200,native],['nodelink',200,lava],['nodelink',200,{...native,details:{...native.details,ipBlock:{type:'Inet6Address',size:-1}}}],['lavalink',200,{...lava,details:{...lava.details,blockIndex:0}}]]) assert.throws(()=>readRoutePlannerSnapshot(backend,status,value),{code:'INVALID_PROTOCOL_RESPONSE'});
 for(const kind of ['RotatingIpRoutePlanner','NanoIpRoutePlanner','BalancingIpRoutePlanner']){
   const details={ipBlock:lava.details.ipBlock,failingAddresses:[],...(kind==='RotatingIpRoutePlanner'?{rotateIndex:'0',ipIndex:'1',currentAddress:'/192.0.2.1'}:kind==='NanoIpRoutePlanner'?{currentAddressIndex:'2'}:{})};
   assert.deepEqual(readRoutePlannerSnapshot('lavalink',200,{class:kind,details}),{backend:'lavalink',enabled:true,class:kind,details});
 }
 assert.equal(routePlannerAddress('/192.0.2.1'),'192.0.2.1');
 assert.equal(routePlannerAddress('2001:db8::1'),'2001:db8::1');
 for(const value of ['example.invalid','192.0.2.1/24','/','',null])assert.throws(()=>routePlannerAddress(value),TypeError);
});

test('strict planner routes distinguish HTTP 204 from 200 null and reject false mutation acknowledgements',async t=>{
 const {node}=createPlayer(t),calls=[],bodies=[];
 let status=200,body=native;
 const server=http.createServer(async (req,res)=>{
   calls.push([req.method,req.url]);const data=[];for await(const part of req)data.push(part);
   bodies.push(Buffer.concat(data).toString());res.writeHead(status,{'content-type':'application/json'});
   res.end(status===204?'':JSON.stringify(body));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 node.port=server.address().port;node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});node.isNodeLink=true;
 assert.deepEqual(await node.rest.getRoutePlannerSnapshot(),{backend:'nodelink',...native});
 node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});node.isNodeLink=false;
 status=204;assert.deepEqual(await node.rest.getRoutePlannerSnapshot(),{backend:'lavalink',enabled:false});
 status=200;body=null;await assert.rejects(node.rest.getRoutePlannerSnapshot(),{code:'INVALID_PROTOCOL_RESPONSE'});
 status=204;await node.rest.freeRoutePlannerAddress('/192.0.2.1');await node.rest.freeAllRoutePlannerAddresses();
 assert.deepEqual(JSON.parse(bodies.at(-2)),{address:'192.0.2.1'});
 assert.deepEqual(calls.slice(-2),[['POST','/v4/routeplanner/free/address'],['POST','/v4/routeplanner/free/all']]);
 const before=calls.length;
 await assert.rejects(node.rest.freeRoutePlannerAddress('example.invalid'),TypeError);assert.equal(calls.length,before);
 status=200;body=null;await assert.rejects(node.rest.freeAllRoutePlannerAddresses(),{code:'INVALID_PROTOCOL_RESPONSE'});
 status=500;body={message:'disabled fixture'};await assert.rejects(node.rest.freeAllRoutePlannerAddresses(),{statusCode:500});
});
