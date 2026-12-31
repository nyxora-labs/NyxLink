const assert = require('node:assert/strict');
const { Track } = require('../../dist');
const { acousticRecommendations } = require('../../dist/src/autoplay/AcousticRecommendation');

// Shared native PCM acceptance with no Discord connection or playback.
async function verifyAcousticBackend(manager, node, guild, enabled, checks) {
  // Exercise the SDK ranker against actual decoded local PCM, without
  // creating a Discord voice connection or starting playback.
  const loadAcousticTrack = async name => {
    const result = await node.rest.loadTracks(`local:/fixtures/acoustic-${name}.wav`, { timeoutMs: 10000 });
    assert.equal(result.loadType, 'track');
    return new Track(result.data);
  };
  const seed = await loadAcousticTrack('seed');
  const different = await loadAcousticTrack('different');
  const similar = await loadAcousticTrack('similar');
  assert.equal(new Set([seed.encoded, different.encoded, similar.encoded]).size, 3);
  const candidates = [different, similar];
  const context = { manager, node, guildId: guild };
  const rank = fallback => acousticRecommendations(node, context, seed, candidates,
    { fallback, sampleMs: 1000, timeoutMs: 15000 }, AbortSignal.timeout(16000), () => true);
  if (enabled) {
    // Strict fallback makes the assertion fail if any required PCM is
    // unavailable, rather than accidentally accepting metadata order.
    const ranked = await rank('none');
    assert.deepEqual(ranked.map(track => track.encoded), [similar.encoded]);
    checks.push('actual NodeLink raw PCM acoustic ranking of synthetic tracks');
  } else {
    assert.deepEqual(await rank('none'), []);
    assert.deepEqual(await rank('traditional'), candidates);
    checks.push('disabled real PCM endpoint: strict and traditional fallback');
  }
}
module.exports = { verifyAcousticBackend };
