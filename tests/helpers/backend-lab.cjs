const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createContainerCommand, ensureContainerImage } = require('./container-command.cjs');
const pinnedImages = require('../integration/backend-servers.json');
const profile = process.env.NYXLINK_NODELINK_PROFILE || 'baseline';
if (!['baseline', 'modern', 'patched', 'release', 'seek-dev', 'seek-candidate'].includes(profile)) throw new Error('Unknown NodeLink test profile');
// The patched profile ONLY targets the explicit locally built CI image; it
// cannot silently replace an immutable baseline or modern production image.
const patchedImage = {
  image: 'nyxlink-nodelink-seek-patch:local',
  commit: 'a283f2f4e2f16e856a0da315a946fad2bfb9989d'
};
// Source-pinned, locally built diagnostic image; never the released backend.
const seekDevImage = {
  image: 'nyxlink-nodelink-seek-dev:local',
  commit: '7b02e9b0780ea32a6de8b1c081866a9a39387ad4',
  version: '3.10.0'
};
const seekCandidateImage = {
  image: 'nyxlink-nodelink-seek-candidate:local',
  commit: '71a7853ae02f9bee06cf6dc03e8576b2b54262cf',
  version: '3.10.0'
};
const images = {
  lavalink: ['release', 'seek-dev', 'seek-candidate'].includes(profile) ? pinnedImages.lavalinkRelease : pinnedImages.lavalink,
  nodelink: profile === 'seek-candidate' ? seekCandidateImage :
    profile === 'seek-dev' ? seekDevImage :
    profile === 'patched' ? patchedImage :
    profile === 'release' ? pinnedImages.nodelinkRelease :
    profile === 'modern' ? pinnedImages.nodelinkModern : pinnedImages.nodelink
};

// Pull immutable images separately from container startup: a cold registry
// download can take much longer than a local container command.
async function ensureImage(command, image, localOnly = false) {
  try {
    await command(['image', 'inspect', image]);
    return;
  } catch (error) {
    if (localOnly) throw new Error('Required locally built image is unavailable: ' + image, { cause: error });
  }
  await command(['pull', image], 600000);
}

function tone(samples = 48000, switchFrequencyAt = Infinity, frequency = 440) {
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 48000 * 10) throw new TypeError('Invalid fixture duration');
  const data = Buffer.alloc(44 + samples * 2);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(48000, 24); data.writeUInt32LE(96000, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * (i >= switchFrequencyAt ? 880 : frequency) / 48000) * 2000), 44 + i * 2);
  return data;
}

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return server.address().port;
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function withBackendLab(run, options = {}) {
  if (options.admissionProbe && profile !== 'release') throw new Error('Admission probe requires the immutable release profile.');
  if (process.platform !== 'linux') throw new Error('The isolated backend lab requires a Linux container host.');
  const engine = process.env.NYXLINK_CONTAINER_ENGINE || 'podman';
  const root = path.resolve(__dirname, '../..');
  await fs.mkdir(path.join(root, '.runtime/integration'), { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, '.runtime/integration/run-'));
  const password = randomBytes(24).toString('hex');
  const command = createContainerCommand(engine, [password]);
  const redact = value => String(value ?? '').replaceAll(password, '[REDACTED]');
  const media = tone();
  // A frequency transition at 500ms makes an actual seek audible/measurable:
  // before 500ms = 440Hz, after 500ms = 880Hz.
  const seekMedia = tone(48000 * 3, 48000 / 2);
  await fs.writeFile(path.join(directory, 'tone.wav'), media);
  await fs.writeFile(path.join(directory, 'seek-tone.wav'), seekMedia);
  if (options.acoustic) {
    // Distinct track identities, original single-frequency test signals only.
    await fs.writeFile(path.join(directory, 'acoustic-seed.wav'), tone(48000 * 2));
    await fs.writeFile(path.join(directory, 'acoustic-similar.wav'), tone(48000 * 2));
    await fs.writeFile(path.join(directory, 'acoustic-different.wav'), tone(48000 * 2, Infinity, 2600));
  }
  // Optional slow, original fixture for an actual client-cancellation probe.
  const slowMedia = options.seekRegression ? tone(48000 * 10, 48000 / 2) : null;
  const slowStats = { started: 0, active: 0, cancelled: 0, finished: 0 };
  const mediaServer = http.createServer((req, res) => {
    const slow = Boolean(slowMedia && req.url === '/seek-slow.wav');
    const fixture = req.url === '/tone.wav' ? media :
      req.url === '/seek-tone.wav' || (options.seekRegression && req.url === '/seek-tone') ? seekMedia :
      slow ? slowMedia : undefined;
    if (!fixture) { res.writeHead(404); res.end(); return; }
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), fixture.length - 1) : fixture.length - 1;
    if (start > end) { res.writeHead(416); res.end(); return; }
    res.writeHead(range ? 206 : 200, {
      'content-type': 'audio/wav', 'content-length': end - start + 1, 'accept-ranges': 'bytes',
      ...(range ? { 'content-range': `bytes ${start}-${end}/${fixture.length}` } : {}),
    });
    if (req.method === 'HEAD') { res.end(); return; }
    // Keep small header/range probes fast; throttle only substantive reads.
    if (!slow || end - start + 1 < 128 * 1024) {
      res.end(fixture.subarray(start, end + 1)); return;
    }
    slowStats.started++;
    slowStats.active++;
    let offset = start;
    let timer;
    const pump = () => {
      if (res.destroyed) return;
      const next = Math.min(offset + 4096, end + 1);
      const accepted = res.write(fixture.subarray(offset, next));
      offset = next;
      if (offset > end) { res.end(); return; }
      const schedule = () => { if (!res.destroyed) timer = setTimeout(pump, 15); };
      if (accepted) schedule(); else res.once('drain', schedule);
    };
    res.once('close', () => {
      clearTimeout(timer);
      slowStats.active--;
      if (res.writableFinished) slowStats.finished++; else slowStats.cancelled++;
    });
    pump();
  });
  const mediaPort = await listen(mediaServer);
  const lavalinkMetricsEndpoint = options.lavalinkMetrics ? '/nyxlink-lab/prometheus' : undefined;
  const containers = [];
  const backends = [];
  try {
    for (const kind of (options.admissionProbe ? ['nodelink'] : ['lavalink', 'nodelink'])) {
      // Download separately so registry latency cannot consume the startup
      // deadline, and never retry a container start or a protocol assertion.
      await ensureContainerImage(command, images[kind].image);
      const port = await freePort();
      const name = `nyxlink-test-${kind}-${process.pid}-${randomBytes(3).toString('hex')}`;
      const configPath = path.join(directory, kind === 'lavalink' ? 'application.yml' : 'config.js');
      const config = kind === 'lavalink' ? `server:\n  address: 127.0.0.1\n  port: ${port}\nlavalink:\n  server:\n    password: '${password}'\n    sources:\n      youtube: false\n      soundcloud: false\n      bandcamp: false\n      twitch: false\n      vimeo: false\n      nico: false\n      http: true\n      local: true\nlogging:\n  level:\n    root: WARN\n${lavalinkMetricsEndpoint ? `metrics:\n  prometheus:\n    enabled: true\n    endpoint: ${lavalinkMetricsEndpoint}\n` : ''}` : `import {config} from './config.default.js';\nconfig.server.host='127.0.0.1'; config.server.port=${port}; config.server.password='${password}'; config.server.autoUpdate.enabled=false;\nconfig.cluster.enabled=false; ${options.profiler ? `config.cluster.endpoint.patchEnabled=true; config.cluster.endpoint.allowExternalPatch=false; config.cluster.endpoint.code='${password}';` : ''} config.logging.level='warn'; config.logging.file.enabled=false; config.cache.diskEnabled=false;\nfor(const source of Object.values(config.sources)) if(source && typeof source==='object') source.enabled=false;\nconfig.sources.http.enabled=true; config.sources.local.enabled=true; config.sources.local.basePath='/fixtures';\nfor(const source of Object.values(config.lyrics)) if(source && typeof source==='object') source.enabled=false;\nconfig.api.enableLoadStreamEndpoint=${Boolean(options.streaming)}; ${options.hls ? 'config.api.enableHlsEndpoint=true;' : ''} ${options.metrics ? `config.api.metrics={...config.api.metrics,enabled:true,authorization:{type:'Bearer',password:'${password}'}};` : ''} config.api.enableTrackStreamEndpoint=${Boolean(options.streaming)}; config.playback.mix.enabled=${options.mix !== false}; config.playback.mix.maxLayersMix=${options.mixLimit ?? 5};\n${options.admissionProbe ? 'config.admission.enabled=true; config.admission.guild.baseCapacity=5; config.admission.guild.refillRatePerSecond=1;' : ''}\nexport default config;\n`;
      await fs.writeFile(configPath, config, { mode: 0o600 });
      const mount = kind === 'lavalink' ? '/opt/Lavalink/application.yml' : '/app/config.js';
      // Match the owner of the mode-0600 fixture on both local and CI hosts.
      const args = ['run', '-d', '--name', name, '--user', `${process.getuid()}:${process.getgid()}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'host', '--memory', '768m', '--cpus', '1',
        '-v', `${configPath}:${mount}:ro`, '-v', `${directory}:/fixtures:ro`];
      if (kind === 'lavalink') args.push('-e', 'JAVA_TOOL_OPTIONS=-Xms64m -Xmx384m');
      else {
        const pluginsPath = path.join(directory, 'plugins');
        await fs.mkdir(pluginsPath);
        // Its startup updater must not replace dependencies inside a pinned image.
        if (options.profiler) args.push('-e','NODELINK_PROFILER_DIR=/tmp/nyxlink-profiler');
        args.push('--read-only', '--tmpfs', '/tmp:rw,nosuid,size=64m', '-e', 'npm_config_offline=true', '-v', `${pluginsPath}:/app/plugins:ro`, '-e', `NODELINK_SERVER_PORT=${port}`, '-e', 'NODELINK_SERVER_HOST=127.0.0.1', '-e', `NODELINK_SERVER_PASSWORD=${password}`, '-e', 'NODELINK_CLUSTER_ENABLED=false');
      }
      args.push(images[kind].image);
      args.splice(1, 0, '--pull=never');
      containers.push(name);
      await command(args);
      const url = `http://127.0.0.1:${port}`;
      let info;
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        try {
          const response = await fetch(`${url}/v4/info`, { headers: { Authorization: password }, signal: AbortSignal.timeout(1500) });
          if (response.ok) { info = await response.json(); break; }
        } catch {}
        const state = await command(['inspect', '--format', '{{.State.Status}}', name]);
        if (state.stdout.trim() !== 'running') break;
        await delay(250);
      }
      if (!info) {
        const logs = await command(['logs', '--tail', '25', name]).catch(error => ({ stdout: error.message }));
        throw new Error(redact(`${kind} failed to start: ${logs.stdout}`));
      }
      if (images[kind].version && info.version?.semver !== images[kind].version) {
        throw new Error(`${kind} server version does not match pinned profile`);
      }
      if (images[kind].commit) {
        const revision = await command(['inspect', '--format', '{{ index .Config.Labels "org.opencontainers.image.revision" }}', name]);
        if (revision.stdout.trim() !== images[kind].commit) throw new Error(`${kind} container revision does not match pinned profile`);
      }
      backends.push({ kind, host: '127.0.0.1', port, password, secure: false, identifier: `lab-${kind}`, version: info.version.semver, image: images[kind].image, ...(images[kind].commit ? { sourceRevision: images[kind].commit } : {}) });
    }
    return await run({ backends, lavalinkMetricsEndpoint, mediaUrl: `http://127.0.0.1:${mediaPort}/tone.wav`, seekMediaUrl: `http://127.0.0.1:${mediaPort}/seek-tone.wav`, ...(options.seekRegression ? {
      extensionlessSeekUrl: `http://127.0.0.1:${mediaPort}/seek-tone`,
      slowSeekUrl: `http://127.0.0.1:${mediaPort}/seek-slow.wav`,
      seekSourceStats: () => ({ ...slowStats })
    } : {}), directory });
  } finally {
    for (const name of containers.reverse()) {
      await command(['stop', '--time', '3', name]).catch(() => {});
      await command(['rm', name]).catch(() => {});
    }
    mediaServer.closeAllConnections();
    await new Promise(resolve => mediaServer.close(resolve));
    // Generated credentials exist only while this lab invocation runs.
    await fs.rm(path.join(directory, 'application.yml'), { force: true });
    await fs.rm(path.join(directory, 'config.js'), { force: true });
  }
}

module.exports = { withBackendLab, ensureImage };
