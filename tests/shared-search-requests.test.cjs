const test = require('node:test');
const assert = require('node:assert/strict');
const { SharedSearchRequests } = require('../dist/src/search/SharedSearchRequests.js');

test('shared searches isolate subscriber cancellation without cancelling another caller', async () => {
  const requests = new SharedSearchRequests();
  let finishLoad;
  const backend = new Promise(resolve => { finishLoad = resolve; });
  let activeSignal, calls = 0;
  const load = signal => { calls++; activeSignal = signal; return backend; };
  const first = new AbortController();
  const second = new AbortController();
  const cancelled = requests.run('same-key', first.signal, load);
  const surviving = requests.run('same-key', second.signal, load);
  const rejected = assert.rejects(cancelled, /first caller cancelled/);
  await new Promise(resolve => setImmediate(resolve));
  first.abort(new Error('first caller cancelled'));
  await rejected;
  assert.equal(calls, 1);
  assert.equal(activeSignal.aborted, false);
  finishLoad({ value: 42 });
  assert.deepEqual(await surviving, { value: 42 });
  requests.close();
});

test('closing shared requests rejects pending subscribers even with a non-cooperative backend', async () => {
  const requests = new SharedSearchRequests();
  let activeSignal;
  const load = signal => {
    activeSignal = signal;
    return new Promise(() => {});
  };
  const caller = new AbortController();
  const pending = requests.run('never-finishes', caller.signal, load);
  const rejected = assert.rejects(pending, /shut down/i);
  await new Promise(resolve => setImmediate(resolve));
  requests.close();
  await rejected;
  assert.equal(activeSignal.aborted, true);
});

test('shared backend rejection reaches all subscribers and subsequent calls can retry', async () => {
  const requests = new SharedSearchRequests();
  let rejectBackend;
  const backend = new Promise((_resolve, reject) => { rejectBackend = reject; });
  let calls = 0;
  const load = () => { calls++; return backend; };
  const a = requests.run('failed', new AbortController().signal, load);
  const b = requests.run('failed', new AbortController().signal, load);
  const checkA = assert.rejects(a, /HTTP 429/);
  const checkB = assert.rejects(b, /HTTP 429/);
  await new Promise(resolve => setImmediate(resolve));
  rejectBackend(new Error('HTTP 429'));
  await Promise.all([checkA, checkB]);
  assert.equal(calls, 1);
  assert.equal(await requests.run('failed', new AbortController().signal, async () => 'retried'), 'retried');
  requests.close();
});

test('aborting every subscriber releases the shared key without waiting for transport cleanup', async () => {
  const requests = new SharedSearchRequests();
  let calls = 0, firstSignal;
  const load = signal => {
    calls++;
    if (calls === 1) {
      firstSignal = signal;
      return new Promise(() => {});
    }
    return Promise.resolve('replacement response');
  };
  const a = new AbortController(), b = new AbortController();
  const first = requests.run('reusable', a.signal, load);
  const second = requests.run('reusable', b.signal, load);
  const firstRejected = assert.rejects(first, /stop a/);
  const secondRejected = assert.rejects(second, /stop b/);
  await new Promise(resolve => setImmediate(resolve));
  a.abort(new Error('stop a'));
  b.abort(new Error('stop b'));
  await Promise.all([firstRejected, secondRejected]);
  assert.equal(firstSignal.aborted, true);
  assert.equal(await requests.run('reusable', new AbortController().signal, load), 'replacement response');
  assert.equal(calls, 2);
  requests.close();
});

test('shared search coalescing stays within its 128-operation capacity and drains on close', async () => {
  const requests = new SharedSearchRequests();
  const pending = [];
  let started = 0;
  for (let i = 0; i < 128; i++) {
    const operation = requests.run('entry-' + i, new AbortController().signal, async () => {
      started++;
      return new Promise(() => {});
    });
    pending.push(operation.then(() => 'unexpected-success', () => 'cancelled'));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started, 128);
  let overflowCalls = 0;
  const overflow = await requests.run('overflow', new AbortController().signal, async () => {
    overflowCalls++;
    return 'unshared-overflow';
  });
  assert.equal(overflow, 'unshared-overflow');
  assert.equal(overflowCalls, 1);
  requests.close();
  assert.deepEqual(new Set(await Promise.all(pending)), new Set(['cancelled']));
});

test('closed shared searches cannot restart new backend operations', async () => {
  const requests = new SharedSearchRequests();
  requests.close();
  requests.close();
  let called = false;
  await assert.rejects(requests.run('after-shutdown', new AbortController().signal, async () => {
    called = true;
    return 'wrong';
  }), /shut down/i);
  assert.equal(called, false);
});

test('100 subscribers share one backend without retaining cancelled subscribers or shared abort listeners', async () => {
  const { getEventListeners } = require('node:events');
  const requests = new SharedSearchRequests();
  let finish, sharedSignal, calls = 0;
  const backend = new Promise(resolve => { finish = resolve; });
  const controllers = Array.from({ length: 100 }, () => new AbortController());
  const outcomes = controllers.map(controller => requests.run('burst', controller.signal, signal => {
    calls++; sharedSignal = signal; return backend;
  }).then(value => value, error => error.message));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(getEventListeners(sharedSignal, 'abort').length, 0);
  assert.equal(requests.entries.get('burst').subscribers.size, 100);
  for (let i = 0; i < 100; i += 2) controllers[i].abort(new Error('cancelled'));
  assert.equal(requests.entries.get('burst').subscribers.size, 50);
  assert.ok(controllers.filter((_controller, i) => i % 2 === 0).every(controller =>
    getEventListeners(controller.signal, 'abort').length === 0));
  assert.equal(sharedSignal.aborted, false);
  finish('result');
  const result = await Promise.all(outcomes);
  assert.equal(result.filter(value => value === 'result').length, 50);
  assert.equal(result.filter(value => value === 'cancelled').length, 50);
  assert.equal(requests.entries.size, 0);
  assert.ok(controllers.every(controller => getEventListeners(controller.signal, 'abort').length === 0));
});

test('same-turn replacement is independent and late abandoned completion cannot evict it', async () => {
  const requests = new SharedSearchRequests();
  const caller = new AbortController();
  let finishOld, finishNew, oldSignal, calls = 0;
  const oldBackend = new Promise(resolve => { finishOld = resolve; });
  const newBackend = new Promise(resolve => { finishNew = resolve; });
  const load = signal => { calls++; if (calls === 1) { oldSignal = signal; return oldBackend; } return newBackend; };
  const original = requests.run('key', caller.signal, load);
  const rejected = assert.rejects(original, /cancelled/);
  await new Promise(resolve => setImmediate(resolve));
  caller.abort(new Error('cancelled'));
  // No microtask gap is needed before reusing the key.
  const replacement = requests.run('key', new AbortController().signal, load);
  assert.equal(oldSignal.aborted, true);
  finishOld('stale'); await rejected;
  await new Promise(resolve => setImmediate(resolve));
  const joined = requests.run('key', new AbortController().signal, load);
  finishNew('fresh');
  assert.deepEqual(await Promise.all([replacement, joined]), ['fresh', 'fresh']);
  assert.equal(calls, 2);
});

test('close removes subscriber callbacks even from a backend that ignores cancellation', async () => {
  const { getEventListeners } = require('node:events');
  const requests = new SharedSearchRequests();
  const controller = new AbortController();
  let backendSignal;
  const operation = requests.run('stalled', controller.signal, signal => {
    backendSignal = signal;
    return new Promise(() => {});
  });
  const rejected = assert.rejects(operation, /shut down/i);
  await new Promise(resolve => setImmediate(resolve));
  const entry = requests.entries.get('stalled');
  requests.close();
  await rejected;
  assert.equal(entry.subscribers.size, 0);
  assert.equal(requests.entries.size, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal(backendSignal.aborted, true);
});

test('aborting before backend dispatch skips it and consumes the late rejection path', async () => {
  const requests = new SharedSearchRequests();
  const controller = new AbortController();
  let calls = 0;
  const operation = requests.run('never-dispatched', controller.signal, async () => { calls++; return 'wrong'; });
  const rejected = assert.rejects(operation, /cancelled/);
  controller.abort(new Error('cancelled'));
  await rejected; await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
  assert.equal(requests.entries.size, 0);
});
