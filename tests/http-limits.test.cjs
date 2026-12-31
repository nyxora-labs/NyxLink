const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { makeRequest, makeStreamRequest } = require('../dist/src/Util');

async function server(t, handler) {
  const active = http.createServer(handler);
  active.listen(0, '127.0.0.1');
  await once(active, 'listening');
  t.after(() => { active.closeAllConnections(); return new Promise(resolve => active.close(resolve)); });
  return 'http://127.0.0.1:' + active.address().port;
}

test('HTTP deadline rejects a response that keeps sending bytes', {timeout:5000}, async t => {
  const origin = await server(t, (_req, res) => {
    res.writeHead(200, {'content-type':'text/plain'});
    res.write('a');
    const timer = setInterval(() => res.write('a'), 15);
    res.once('close', () => clearInterval(timer));
  });
  await assert.rejects(makeRequest(origin, {throwOnError:true}, 150, 0), {code:'ETIMEDOUT'});
});

test('compressed HTTP responses are bounded by decoded size and never retried', {timeout:10000}, async t => {
  const body = zlib.gzipSync(Buffer.alloc(33 * 1024 * 1024, 65));
  let requests = 0;
  const origin = await server(t, (_req, res) => {
    requests++;
    res.writeHead(200, {'content-encoding':'gzip','content-type':'text/plain'});
    res.end(body);
  });
  await assert.rejects(makeRequest(origin, {throwOnError:true}, 5000, 2, 0), {code:'HTTP_RESPONSE_TOO_LARGE'});
  assert.equal(requests,1);
});

test('truncated compressed responses reject instead of hanging', {timeout:5000}, async t => {
  const origin = await server(t, (_req, res) => {
    res.writeHead(200, {'content-encoding':'gzip'});
    res.end(Buffer.from([31,139,8,0,0]));
  });
  await assert.rejects(makeRequest(origin, {throwOnError:true}, 1000, 0));
});

test('ordinary JSON redirect-shaped properties are not transport directives', async t => {
  const origin = await server(t, (_req, res) => {
    res.writeHead(200, {'content-type':'application/json'});
    res.end(JSON.stringify({_redirect:'/not-a-redirect', value:42}));
  });
  assert.deepEqual(await makeRequest(origin, {throwOnError:true}, 1000, 0), {_redirect:'/not-a-redirect', value:42});
});

test('permanent HTTP errors do not retry even in legacy mode', async t => {
  let requests = 0;
  const origin = await server(t, (_req, res) => { requests++; res.writeHead(401); res.end(); });
  assert.equal(await makeRequest(origin, {}, 1000, 3, 0), undefined);
  await assert.rejects(makeRequest(origin, {throwOnError:true}, 1000, 3, 0), {statusCode:401});
  assert.equal(requests,2);
});

test('excessive Retry-After is respected without starting an earlier retry', async t => {
  let requests = 0;
  const origin = await server(t, (_req, res) => { requests++; res.writeHead(429, {'retry-after':'120'}); res.end(); });
  await assert.rejects(makeRequest(origin, {throwOnError:true}, 1000, 3, 0), {statusCode:429,retryAfterMs:120000});
  assert.equal(requests,1);
});

test('streaming URL policy rejects credentials and leaves caller headers untouched', async t => {
  const origin = await server(t, (_req, res) => res.end('hello'));
  const headers = {HOST:'incorrect.invalid','X-Test':'value'};
  const result = await makeStreamRequest(origin, {headers}, 1000);
  let data = '';
  for await (const chunk of result.stream) data += chunk.toString();
  assert.equal(data,'hello');
  assert.deepEqual(headers,{HOST:'incorrect.invalid','X-Test':'value'});
  await assert.rejects(makeStreamRequest(origin.replace('://','://user:secret@'), {}, 1000), {code:'HTTP_POLICY_REJECTED'});
});

test('stream opening deadline bounds trickled non-success response bodies', {timeout:5000}, async t => {
  let closed;
  const ended = new Promise(resolve => { closed = resolve; });
  const origin = await server(t, (_req, res) => {
    res.writeHead(503, {'content-type':'text/plain'});
    res.write('e');
    const timer = setInterval(() => res.write('e'), 10);
    res.once('close', () => { clearInterval(timer); closed(); });
  });
  await assert.rejects(makeStreamRequest(origin, {}, 150), { code:'ETIMEDOUT' });
  await ended;
});

test('the stream opening deadline also bounds time waiting for an HTTP agent socket', {timeout:5000}, async t => {
  let requests = 0;
  const origin = await server(t, (_req,res) => { requests++; res.writeHead(200); res.write('active'); });
  const agent = new http.Agent({keepAlive:true,maxSockets:1});
  t.after(() => agent.destroy());
  const first = await makeStreamRequest(origin, {agent}, 1000);
  first.stream.on('error',()=>{});
  try {
    await assert.rejects(makeStreamRequest(origin, {agent}, 120), {code:'ETIMEDOUT'});
    assert.equal(requests,1);
  } finally { first.stream.destroy(); }
});

test('a successful stream may outlive its opening deadline while data remains active', {timeout:5000}, async t => {
  const origin = await server(t, (_req, res) => {
    res.writeHead(200); res.write('start');
    let remaining = 12;
    const timer = setInterval(() => {
      if (--remaining === 0) { clearInterval(timer); res.end('end'); }
      else res.write('.');
    }, 35);
    res.once('close', () => clearInterval(timer));
  });
  const {stream} = await makeStreamRequest(origin, {}, 200);
  let body = '';
  for await (const chunk of stream) body += chunk.toString();
  assert.equal(body,'start...........end');
});

test('invalid stream timeout, pre-aborted requests and unserializable bodies never dispatch', async t => {
  let requests=0;
  const origin=await server(t, (_req,res)=>{requests++;res.end('unexpected');});
  for(const timeout of [-1,NaN,Infinity,1.5,2147483648]) await assert.rejects(makeStreamRequest(origin,{},timeout),RangeError);
  const controller=new AbortController();controller.abort();
  await assert.rejects(makeStreamRequest(origin,{signal:controller.signal},1000),{name:'AbortError'});
  const circular={};circular.self=circular;
  await assert.rejects(makeStreamRequest(origin,{method:'POST',body:circular},1000),TypeError);
  assert.equal(requests,0);
});

test('stream failures retain HTTP status, Retry-After and typed network error codes', async t => {
  const origin=await server(t, (_req,res)=>{res.writeHead(429,{'retry-after':'2','content-type':'application/json'});res.end('{"message":"wait"}');});
  await assert.rejects(makeStreamRequest(origin,{},1000),{statusCode:429,retryAfterMs:2000});
  const controller=new AbortController();
  const stalled=await server(t,()=>{});
  const pending=makeStreamRequest(stalled,{signal:controller.signal},1000);
  controller.abort();
  await assert.rejects(pending,{code:'ABORT_ERR'});
});
