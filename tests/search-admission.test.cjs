const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { SearchAdmission } = require('../dist/src/search/SearchAdmission');
const turn = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
const signal = () => new AbortController().signal;

test('bounded FIFO rejects overflow and reuses capacity after waiting cancellation', async () => {
  const admission = new SearchAdmission(1,2), gate = deferred(), order = [];
  const first = admission.run(signal(), () => gate.promise);
  const controller = new AbortController();
  const cancelled = admission.run(controller.signal, async () => { order.push('wrong'); });
  const rejected = assert.rejects(cancelled, /cancelled/);
  const second = admission.run(signal(), async () => { order.push('second'); return 2; });
  await assert.rejects(admission.run(signal(), async () => 0), {code:'SEARCH_QUEUE_FULL'});
  controller.abort(new Error('cancelled'));
  await rejected;
  assert.equal(getEventListeners(controller.signal, 'abort').length,0);
  const third = admission.run(signal(), async () => { order.push('third'); return 3; });
  await turn(); assert.deepEqual(order,[]);
  gate.resolve(1);
  assert.deepEqual(await Promise.all([first,second,third]),[1,2,3]);
  assert.deepEqual(order,['second','third']);
});

test('an admitted non-cooperative request retains its slot until settlement', async () => {
  const admission = new SearchAdmission(1,1), gate = deferred(), controller = new AbortController();
  let calls=0;
  const first = admission.run(controller.signal, () => { calls++; return gate.promise; });
  const second = admission.run(signal(), async () => { calls++; return 2; });
  await turn();
  controller.abort(); await turn();
  assert.equal(calls,1);
  await assert.rejects(admission.run(signal(), async()=>3),{code:'SEARCH_QUEUE_FULL'});
  gate.resolve(1);
  assert.deepEqual(await Promise.all([first,second]),[1,2]);
});

test('close rejects queued jobs and pre-aborted jobs never dispatch', async () => {
  const admission = new SearchAdmission(1,1), controller = new AbortController(), gate = deferred();
  controller.abort();
  await assert.rejects(admission.run(controller.signal, async () => 'wrong'),{name:'AbortError'});
  const active = admission.run(signal(),()=>gate.promise);
  const waiting = new AbortController();
  const queued = admission.run(waiting.signal,async()=> 'wrong');
  const rejected = assert.rejects(queued,/shut down/);
  await turn(); admission.close();
  await rejected;
  assert.equal(getEventListeners(waiting.signal,'abort').length,0);
  await assert.rejects(admission.run(signal(),async()=> 'wrong'),/shut down/);
  gate.resolve('done'); assert.equal(await active,'done');
});

test('a request failure releases a slot and disabled waiting rejects immediately', async () => {
  const admission = new SearchAdmission(1,0);
  const failed = admission.run(signal(),async()=>{throw new Error('backend failed');});
  const rejected = assert.rejects(failed,/backend failed/);
  await assert.rejects(admission.run(signal(),async()=>0),{code:'SEARCH_QUEUE_FULL'});
  await rejected; await turn();
  assert.equal(await admission.run(signal(),async()=>1),1);
});

test('capacity is isolated and validated', async () => {
  const a=new SearchAdmission(1), b=new SearchAdmission(1), gate=deferred();
  const first=a.run(signal(),()=>gate.promise);
  assert.equal(await b.run(signal(),async()=>42),42);
  gate.resolve(1); await first;
  for (const n of [0,-1,1.5,101,Infinity,NaN,null]) assert.throws(()=>new SearchAdmission(n),TypeError);
  for (const n of [-1,1.5,10001,Infinity,NaN,null]) assert.throws(()=>new SearchAdmission(1,n),TypeError);
});

test('admission counters are detached, exact through overflow, cancellation and failed settlement',async()=>{
  const q=new SearchAdmission(1,2), gate=deferred(), a=new AbortController(), b=new AbortController();
  const first=q.run(signal(),()=>gate.promise);
  const second=q.run(a.signal,async()=>2), third=q.run(b.signal,async()=>{throw Error('failed');});
  const cancelled=assert.rejects(second,/cancelled/), failed=assert.rejects(third,/failed/);
  await assert.rejects(q.run(signal(),async()=>4),{code:'SEARCH_QUEUE_FULL'});
  const before=q.snapshot();
  assert.deepEqual(before,{enabled:true,closed:false,concurrency:1,queueLimit:2,active:1,queued:2,peakActive:1,peakQueued:2,admitted:1,settled:0,rejectedFull:1,cancelledQueued:0});
  before.active=1000; before.admitted=999;
  a.abort(new Error('cancelled'));await cancelled;
  assert.equal(q.snapshot().queued,1);assert.equal(q.snapshot().cancelledQueued,1);
  gate.resolve(1);await first;await failed;
  assert.deepEqual(q.snapshot(),{enabled:true,closed:false,concurrency:1,queueLimit:2,active:0,queued:0,peakActive:1,peakQueued:2,admitted:2,settled:2,rejectedFull:1,cancelledQueued:1});
  q.close();assert.equal(q.snapshot().closed,true);
});

test('closing counts only removed waiting work and does not fabricate active settlement',async()=>{
  const q=new SearchAdmission(1,1),gate=deferred(), first=q.run(signal(),()=>gate.promise);
  const waiting=q.run(signal(),async()=>2), cancelled=assert.rejects(waiting,/shut down/);
  await turn();q.close();q.close();await cancelled;
  assert.equal(q.snapshot().cancelledQueued,1);assert.equal(q.snapshot().active,1);assert.equal(q.snapshot().settled,0);
  gate.resolve(1);await first;assert.equal(q.snapshot().settled,1);assert.equal(q.snapshot().active,0);
});
