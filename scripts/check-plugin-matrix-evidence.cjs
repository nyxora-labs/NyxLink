'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const manifest = require('../tests/integration/lavalink-plugin-matrix.json');
const { serverPin, matrixProfile } = require('../tests/helpers/lavalink-plugin-lab.cjs');
const { sourceRevision } = require('./check-endurance-evidence.cjs');

const trackers = Object.freeze({ 'xm-mod-http': 'modHttp', 'xm-mod-local': 'modLocal', 'xm-native': 'xmHttp' });
const cases = Object.freeze(Object.keys(manifest).flatMap(name => name === 'xm' ? Object.keys(trackers) : [name]));
const filename = (name, server) => name + (server === 'release' ? '-release' : '') + '.json';

function inspectPluginMatrix(revision, server, reports) {
  if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)) throw new TypeError('Invalid source revision');
  if (server !== 'baseline' && server !== 'release') throw new TypeError('Invalid server profile');
  const pin = serverPin(server);
  const results = cases.map(profile => {
    const tracker = Object.hasOwn(trackers, profile) ? trackers[profile] : undefined;
    const selected = matrixProfile(tracker ? 'xm' : profile, server);
    const expectedPlugins = selected.plugins.map(p => ({ name: p.advertised ?? p.name, version: p.version, sha256: p.sha256 }));
    const versions = expectedPlugins.map(({ name, version }) => ({ name, version }));
    const jars = selected.plugins.map(p => ({ file: p.name + '-' + p.version + '.jar', sha256: p.sha256 }));
    const required = ['advertised exact plugin version', 'typed info inventory', 'local generated WAV load'];
    if (tracker) required.push('generated tracker fixture recognized through native REST and SDK: ' + tracker);
    if (profile === 'lavadspx') required.push('LavaDSPX high-pass control acknowledged (not measured audio)');
    if (profile === 'java-lyrics' || profile === 'lyrics-kt') required.push('standalone lyrics current-track no-track response');

    const report = reports?.[profile];
    const checks = {
      exactRevision: report?.sourceRevision === revision,
      profile: report?.profile === profile && report?.serverProfile === server,
      server: report?.image === pin.image && isDeepStrictEqual(report?.expectedServer, pin) && isDeepStrictEqual(report?.observedServer, pin),
      pluginPins: isDeepStrictEqual(report?.expectedPlugins, expectedPlugins) && isDeepStrictEqual(report?.plugins, versions) &&
        isDeepStrictEqual(report?.plugin, versions.at(-1)) && isDeepStrictEqual(report?.jars, jars),
      passed: report?.passed === true && !Object.hasOwn(report, 'errorCode'),
      protocol: Array.isArray(report?.checks) && required.every(check => report.checks.includes(check)),
      scope: report?.providersConfigured === false && report?.providerPlaybackVerified === false && report?.discordVoice === false,
      ...(tracker ? { tracker: isDeepStrictEqual(report?.trackerObservations, {
        [tracker + 'Wire']: 'TRACK', [tracker + 'Sdk']: 'TRACK'
      }) && report?.trackerRuntime?.status === 'running' && report.trackerRuntime.exitCode === 0 &&
        report.trackerRuntime.oomKilled === false && !Object.hasOwn(report.trackerRuntime, 'nativeCrash') } : {})
    };
    return { profile, passed: Object.values(checks).every(Boolean), checks };
  });
  return {
    sourceRevision: revision, serverProfile: server, server: pin, expectedProfiles: cases.length,
    passedProfiles: results.filter(result => result.passed).length,
    pluginMatrixEvidenceComplete: results.every(result => result.passed),
    results, providerPlaybackVerified: false, discordVoice: false, releaseApproved: false
  };
}

function readReports(directory, server) {
  if (server !== 'baseline' && server !== 'release') throw new TypeError('Invalid server profile');
  const reports = Object.create(null);
  for (const name of cases) {
    try {
      const file = path.join(directory, filename(name, server));
      const stat = fs.lstatSync(file);
      // Read only bounded plain reports. No artifact-supplied paths, code or raw errors enter the summary.
      if (!stat.isFile() || stat.size > 256 * 1024) continue;
      reports[name] = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* Missing or malformed evidence is a failed profile, not a skipped profile. */ }
  }
  return reports;
}

if (require.main === module) {
  try {
    const [server, directory, ...extra] = process.argv.slice(2);
    if (!server || !directory || extra.length) throw new Error('Usage: check-plugin-matrix-evidence.cjs baseline|release DIRECTORY');
    const revision = sourceRevision();
    if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== revision) throw new Error('Checkout revision differs from workflow');
    const result = inspectPluginMatrix(revision, server, readReports(directory, server));
    console.log(JSON.stringify(result, null, 2));
    if (!result.pluginMatrixEvidenceComplete) process.exitCode = 1;
  } catch {
    console.error('Missing, invalid, or unbound plugin matrix evidence. No release approval inferred.');
    process.exitCode = 1;
  }
}

module.exports = { cases, inspectPluginMatrix, readReports };
