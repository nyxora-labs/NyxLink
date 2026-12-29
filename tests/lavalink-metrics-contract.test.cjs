const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),{once}=require('node:events');
const {BackendDetector}=require('../dist'),{createPlayer}=require('./helpers/player.cjs');
test('Lavalink Prometheus scrape is bounded, same-origin and session-fenced',async t=>{
 const {node}=createPlayer(t);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.2.2'}});
 let status=200,type='text/plain; version=0.0.4',body='fixture_total 1\n',change=false;const calls=[];
 const server=http.createServer((req,res)=>{calls.push(req.url);if(change)node.sessionId='changed';res.writeHead(status,{'content-type':type,...(status===302?{location:'/unexpected'}:{})});res.end(body);});
 server.listen(0,'127.0.0.1');await once(server,'listening');node.port=server.address().port;
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 assert.equal(await node.rest.getLavalinkMetrics(['fixture_total']),body);
 assert.deepEqual(new URL(calls[0],'http://localhost').searchParams.getAll('name[]'),['fixture_total']);
 await assert.rejects(node.rest.getLavalinkMetrics(['../']),TypeError);
 type='text/html';await assert.rejects(node.rest.getLavalinkMetrics(),{code:'INVALID_PROTOCOL_RESPONSE'});
 status=302;await assert.rejects(node.rest.getLavalinkMetrics(),/request failed/);
 assert.equal(calls.length,3);
 status=503;body='private-provider-error';await assert.rejects(node.rest.getLavalinkMetrics(),e=>e.statusCode===503&&!String(e).includes(body));
 const c=new AbortController();c.abort();await assert.rejects(node.rest.getLavalinkMetrics([],{signal:c.signal}),{name:'AbortError'});
 status=200;type='text/plain';change=true;await assert.rejects(node.rest.getLavalinkMetrics(),/context changed/);
});

test('Lavalink custom Prometheus endpoint is explicit, literal and same-origin',async t=>{
 const {node}=createPlayer(t);
 node.isNodeLink=false;node.backend=BackendDetector.detect({version:{semver:'4.3.0'}});
 const calls=[];
 const server=http.createServer((req,res)=>{
   calls.push(req.url);res.writeHead(200,{'content-type':'text/plain; version=0.0.4'});res.end('fixture_total 1\n');
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');node.port=server.address().port;
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 assert.equal(await node.rest.getLavalinkMetrics(['fixture_total'],{endpoint:'/internal/prometheus-v2'}),'fixture_total 1\n');
 const actual=new URL(calls[0],'http://localhost');
 assert.equal(actual.pathname,'/internal/prometheus-v2');
 assert.deepEqual(actual.searchParams.getAll('name[]'),['fixture_total']);
 await node.rest.getLavalinkMetrics();
 assert.equal(calls[1],'/metrics');
 for(const endpoint of ['https://elsewhere.invalid/metrics','//elsewhere.invalid/metrics','metrics','/../metrics','/a/./metrics','/a//metrics','/a/%2e%2e/metrics','/a?x=1','/a#fragment','/a\\\\metrics','/a\nmetrics','/a\n','/a ','/'+ 'x'.repeat(512),null,42]){
   await assert.rejects(node.rest.getLavalinkMetrics([],{endpoint}),TypeError);
 }
 assert.equal(calls.length,2);
 node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true});
 await assert.rejects(node.rest.getLavalinkMetrics([],{endpoint:'/internal/metrics'}),{code:'FEATURE_UNAVAILABLE'});
 assert.equal(calls.length,2);
});
