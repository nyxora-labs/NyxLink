const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzePcm, compareAcousticProfiles, MAX_ACOUSTIC_SAMPLE_MS } = require('../dist/src/autoplay/AcousticProfile');

function pcm(hz, ms = 2000, pulse = false) {
  const data = Buffer.alloc(ms * 192);
  for (let frame = 0; frame < ms * 48; frame++) {
    const t = frame / 48000;
    const gain = pulse ? (t % 0.5 < 0.12 ? 0.6 : 0.02) : 0.4;
    const v = Math.round(Math.sin(2 * Math.PI * hz * t) * gain * 32767);
    data.writeInt16LE(v, frame * 4);
    data.writeInt16LE(v, frame * 4 + 2);
  }
  return data;
}

test('bounded PCM analysis detects spectral differences and similar tones', () => {
  const a = analyzePcm(pcm(440)), b = analyzePcm(pcm(440)), c = analyzePcm(pcm(2600));
  assert.equal(a.durationMs, 2000);
  assert.ok(a.rms > 0.25 && a.rms < 0.31);
  assert.ok(a.bands[1] > 0.95);
  assert.ok(c.bands[2] > 0.95);
  assert.ok(c.brightness > a.brightness);
  assert.equal(a.bpm, null);
  assert.ok(compareAcousticProfiles(a,b) > 0.99);
  assert.ok(compareAcousticProfiles(a,c) < 0.7);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.bands) && Object.isFrozen(a.chroma));
});

test('pulse-train tempo is an estimate and silence or short samples are not profiles', () => {
  const a = analyzePcm(pcm(440, 6000, true));
  assert.ok(a.bpm === 120 || a.bpm === 60, String(a.bpm));
  assert.ok(a.bpmConfidence >= 0.35);
  assert.equal(analyzePcm(Buffer.alloc(192000)), undefined);
  assert.equal(analyzePcm(pcm(440, 500)), undefined);
});

test('invalid alignment, nonbinary input and excessive duration are rejected', () => {
  assert.throws(() => analyzePcm(Buffer.alloc(192001)), /aligned/);
  assert.throws(() => analyzePcm(Buffer.alloc((MAX_ACOUSTIC_SAMPLE_MS + 1) * 192)), /12 seconds/);
  assert.throws(() => analyzePcm('not PCM'), /aligned/);
  assert.throws(() => compareAcousticProfiles({bands:[],chroma:[]}, {bands:[],chroma:[]}), /Invalid/);
});
