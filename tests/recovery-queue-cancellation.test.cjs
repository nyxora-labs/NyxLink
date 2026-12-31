const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { RecoveryQueue } = require('../dist/src/nodes/RecoveryQueue');
const turn = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const cancel = signal => ({ signal, onCancel: () => 'cancelled' });

test('aborting middle and first waiters removes their listeners, preserves FIFO and frees capacity', async () => {
  const q = new RecoveryQueue(1, 4), gate = deferred(), order = [];
  const active = q.run(() => gate.promise, () => 'overflow');
  const controllers = Array.from({length: 4}, () => new AbortController());
  const jobs = controllers.map((c,i) => q.run(async () => { order.push(i); return i; }, () => 'overflow', cancel(c.signal)));
  assert.ok(controllers.every(c => getEventListeners(c.signal, 'abort').length === 1));
  controllers[2].abort(); controllers[0].abort();
  assert.deepEqual(await Promise.all([jobs[2],jobs[0]]), ['cancelled','cancelled']);
  assert.equal(getEventListeners(controllers[2].signal,'abort').length,0);
  assert.equal(getEventListeners(controllers[0].signal,'abort').length,0);
  const replacement = q.run(async () => { order.push(4); return 4; }, () => 'overflow');
  await turn(); assert.deepEqual(order,[]);
  gate.resolve('active');
  assert.deepEqual(await Promise.all([active,...jobs,replacement]), ['active','cancelled',1,'cancelled',3,4]);
  assert.deepEqual(order,[1,3,4]);
  assert.ok(controllers.every(c => getEventListeners(c.signal,'abort').length === 0));
});

test('an already aborted signal wins over overflow; admitted transfers are never cancelled by the queue', async () => {
  const q = new RecoveryQueue(1, 0), active = new AbortController(), already = new AbortController(), gate = deferred();
  already.abort();
  const first = q.run(() => gate.promise, () => 'overflow', cancel(active.signal));
  assert.equal(await q.run(async () => 'wrong', () => 'overflow', cancel(already.signal)),'cancelled');
  assert.equal(await q.run(async () => 'wrong', () => 'overflow'),'overflow');
  assert.equal(getEventListeners(active.signal,'abort').length,0);
  active.abort();
  assert.equal(await q.run(async () => 'wrong', () => 'overflow'),'overflow');
  gate.resolve('completed'); assert.equal(await first,'completed');
});

test('admission removes the wait listener before a transfer invalidates its own intent', async () => {
  const q = new RecoveryQueue(1,1), gate = deferred(), controller = new AbortController();
  const first = q.run(() => gate.promise, () => 'overflow');
  const second = q.run(async () => {
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
    controller.abort();
    return 'recovered';
  }, () => 'overflow', cancel(controller.signal));
  gate.resolve('complete'); await first; assert.equal(await second,'recovered');
});

test('a burst of 100 waiting recoveries reclaims cancelled capacity and drains surviving jobs in order', async () => {
  const q = new RecoveryQueue(1,100), gate = deferred(), order = [];
  const first = q.run(() => gate.promise, () => 'overflow');
  const controllers = Array.from({length:100}, () => new AbortController());
  const jobs = controllers.map((c,i) => q.run(async () => { order.push(i); return i; }, () => 'overflow', cancel(c.signal)));
  for (let i=0; i<100; i+=2) controllers[i].abort();
  const cancelled = await Promise.all(jobs.filter((_job,i) => i%2===0));
  assert.ok(cancelled.every(result => result==='cancelled'));
  const replacement = Array.from({length:50}, (_item,i) => q.run(async () => { order.push(i+100); return i+100; }, () => 'overflow'));
  gate.resolve('active');
  await first; await Promise.all([...jobs,...replacement]);
  assert.deepEqual(order,[...Array.from({length:50},(_item,i)=>2*i+1),...Array.from({length:50},(_item,i)=>100+i)]);
  assert.ok(controllers.every(c => getEventListeners(c.signal,'abort').length===0));
});
