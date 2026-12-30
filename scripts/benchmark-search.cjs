const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { Manager, Node } = require('../dist');
const { DatabaseManager } = require('../dist/src/managers/DatabaseManager');
const { NodeState } = require('../dist/src/typings/types');

const limits = { backendConcurrency: 8, backendQueueLimit: 64, deduplicate: true, timeoutMs: 60000,
  cache: { ttlMs: 600000, maxEntries: 128, maxBytes: 256 * 1024 } };
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function track(identifier, size = 1024) {
  return { loadType: 'track', data: { encoded: 'synthetic-' + identifier,
    info: { title: 'Synthetic', author: 'Local', length: 1000, identifier, isStream: false, isSeekable: true,
      sourceName: 'http', uri: 'http://127.0.0.1/tone.wav', position: 0 },
    pluginInfo: { payload: 'x'.repeat(size) }, userData: {} } };
}

async function run() {
  if (!global.gc) throw new Error('Run with --expose-gc');
  const config = { identifier: 'synthetic-search', host: '127.0.0.1', port: 2333, password: 'synthetic' };
  const manager = new Manager({ nodes: [config], send() {}, options: { database: { type: 'memory' }, search: limits } });
  manager.database = new DatabaseManager(manager);
  const node = new Node(manager, config);
  node.connected = true; node.state = NodeState.READY; manager.nodes.nodes.set(node.identifier, node);
  let calls = 0, inFlight = 0, peak = 0, gate;
  const cases = [], failures = [];
  const expect = (condition, message) => { if (!condition) failures.push(message); };
  const cache = () => ({ bytes: manager.searches.cache.bytes, entries: manager.searches.cache.entries.size });
  const stats = () => manager.getBackendSearchStats();
  const search = (query, requester, signal) => manager.search({ query, requester, node: node.identifier, signal });
  node.rest.loadTracks = async identifier => {
    calls++; inFlight++; peak = Math.max(peak, inFlight);
    try {
      if (gate) await gate.promise;
      else await turn();
      return track(identifier, identifier.includes('oversized') ? limits.cache.maxBytes + 1024 : 1024);
    } finally { inFlight--; }
  };
  const memory = () => { const { heapUsed, rss, external, arrayBuffers } = process.memoryUsage(); return { heapUsed, rss, external, arrayBuffers }; };
  async function phase(name, work) {
    const beforeCalls = calls, start = performance.now(), cpu = process.cpuUsage();
    const result = await work();
    cases.push({ name, durationMs: performance.now() - start, cpuMicros: process.cpuUsage(cpu),
      backendCalls: calls - beforeCalls, ...result, cache: cache(), admission: stats() });
  }
  try {
    global.gc(); const before = memory();
    const corpus = Array.from({ length: 512 }, (_, i) => ({ query: 'cold-' + (i % 64), requester: 'requester-' + i }));
    await phase('cold-deduplicated-burst', async () => {
      const startCalls = calls;
      const results = await Promise.all(corpus.map(({query, requester}) => search(query, requester)));
      expect(calls - startCalls === 64, 'cold burst must dispatch exactly 64 unique backend loads');
      expect(results.every((r,i) => r.tracks.length === 1 && r.tracks[0].requester === corpus[i].requester), 'requester isolation failed');
      expect(cache().entries === 64 && cache().bytes <= limits.cache.maxBytes, 'cold cache inventory outside budget');
      expect(peak <= limits.backendConcurrency, 'backend concurrency exceeded');
      return { callers: corpus.length, completed: results.length };
    });
    await phase('warm-cache-burst', async () => {
      const startCalls = calls;
      const results = await Promise.all(corpus.map(({query, requester}) => search(query, requester + '-warm')));
      expect(calls === startCalls, 'warm cache unexpectedly dispatched backend loads');
      expect(results.every((r,i) => r.tracks[0].requester === corpus[i].requester + '-warm'), 'warm requester isolation failed');
      return { callers: corpus.length, completed: results.length };
    });
    await phase('oversized-bypass', async () => {
      const startCalls = calls, prior = cache();
      await search('oversized', 'a'); await search('oversized', 'b');
      expect(calls - startCalls === 2, 'oversized response must bypass cache');
      expect(cache().entries === prior.entries && cache().bytes === prior.bytes, 'oversized response evicted useful cache');
      return { callers: 2, completed: 2 };
    });
    await phase('saturation-and-cancellation', async () => {
      const startCalls = calls, beforeStats = stats();
      gate = deferred();
      const controllers = Array.from({length: 80}, () => new AbortController());
      const pending = controllers.map((controller, i) => search('burst-' + i, 'burst-requester', controller.signal)
        .then(() => 'completed', error => error.code === 'SEARCH_QUEUE_FULL' ? 'overflow' : error.name === 'AbortError' ? 'cancelled' : 'unexpected'));
      await turn();
      const saturated = stats();
      expect(saturated.active === 8 && saturated.queued === 64, 'queue failed to reach configured saturation');
      for (let i=8; i<24; i++) controllers[i].abort();
      await turn();
      expect(stats().queued === 48, 'queued cancellations did not release capacity');
      gate.resolve(); gate = undefined;
      const results = await Promise.all(pending);
      const completed = results.filter(x=>x==='completed').length;
      const cancelled = results.filter(x=>x==='cancelled').length;
      const overflow = results.filter(x=>x==='overflow').length;
      expect(completed === 56 && cancelled === 16 && overflow === 8, 'unexpected burst outcome');
      expect(calls - startCalls === 56, 'cancelled and overflow callers must not dispatch');
      const after = stats();
      expect(after.cancelledQueued - beforeStats.cancelledQueued === 16 && after.rejectedFull - beforeStats.rejectedFull === 8, 'admission counters disagree with outcomes');
      expect(after.active === 0 && after.queued === 0 && after.admitted === after.settled, 'admission failed to drain');
      expect(cache().bytes <= limits.cache.maxBytes && cache().entries <= limits.cache.maxEntries, 'cache budget exceeded');
      return { callers: controllers.length, completed, cancelled, overflow };
    });
    global.gc(); const after = memory();
    await manager.shutdown();
    global.gc(); const shutdown = memory();
    expect(cache().bytes === 0 && cache().entries === 0, 'cache not cleared on shutdown');
    expect(stats().closed && stats().active === 0 && stats().queued === 0 && inFlight === 0, 'shutdown left benchmark work active');
    return { timestamp: new Date().toISOString(), sourceRevision: process.env.GITHUB_SHA ?? null,
      scope: 'synthetic SDK search, no audio, network or production SLA',
      environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model },
      limits, phases: cases, peakBackendCalls: peak, memoryBytes: { before, after, shutdown },
      shutdown: { cache: cache(), admission: stats() }, failures, passed: failures.length === 0 };
  } finally { gate?.resolve(); await manager.shutdown(); }
}

async function main() {
  const report = await run();
  const output = path.resolve(process.argv[2] || '.runtime/benchmark/search.json');
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  if (!report.passed) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
