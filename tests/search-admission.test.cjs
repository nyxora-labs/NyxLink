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
