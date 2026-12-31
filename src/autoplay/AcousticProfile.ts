/** Bounded descriptors of decoded 48 kHz stereo signed 16-bit little-endian PCM. */
export interface AcousticProfile {
    readonly durationMs: number;
    readonly rms: number;
    readonly peak: number;
    readonly silenceRatio: number;
    readonly brightness: number;
    readonly bands: readonly number[];
    readonly chroma: readonly number[];
    readonly bpm: number | null;
    readonly bpmConfidence: number;
}

const SAMPLE_RATE = 48000, BYTES_PER_MS = 192, FFT_SIZE = 1024, ANALYSIS_RATE = 12000;
export const MAX_ACOUSTIC_SAMPLE_MS = 12000;

function spectrum(samples: Float64Array, real: Float64Array, imaginary: Float64Array): void {
    const n = samples.length;
    for (let i = 0, j = 0; i < n; i++) {
        real[j] = samples[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
        imaginary[j] = 0;
        let bit = n >> 1;
        while (bit && (j & bit)) { j ^= bit; bit >>= 1; }
        j ^= bit;
    }
    for (let length = 2; length <= n; length *= 2) {
        const half = length / 2;
        for (let j = 0; j < half; j++) {
            const angle = -2 * Math.PI * j / length, c = Math.cos(angle), s = Math.sin(angle);
            for (let i = j; i < n; i += length) {
                const k = i + half, r = real[k] * c - imaginary[k] * s, im = real[k] * s + imaginary[k] * c;
                real[k] = real[i] - r; imaginary[k] = imaginary[i] - im;
                real[i] += r; imaginary[i] += im;
            }
        }
    }
}

function normalize(values: number[]): number[] {
    const total = values.reduce((a, b) => a + b, 0);
    return total > 0 ? values.map(value => value / total) : values;
}

/** The envelope estimator is octave-ambiguous; unknown or weak periodicity returns null. */
function estimateTempo(envelope: number[]): { bpm: number | null; bpmConfidence: number } {
    if (envelope.length < 200) return { bpm: null, bpmConfidence: 0 };
    const onsets = envelope.slice(1).map((v, i) => Math.max(0, v - envelope[i]));
    const mean = onsets.reduce((a, b) => a + b, 0) / onsets.length;
    if (mean < 0.0005) return { bpm: null, bpmConfidence: 0 };
    let best = 0, bestLag = 0;
    for (let lag = 17; lag <= 50; lag++) {
        let dot = 0, aa = 0, bb = 0;
        for (let i = lag; i < onsets.length; i++) {
            const a = onsets[i] - mean, b = onsets[i - lag] - mean;
            dot += a * b; aa += a * a; bb += b * b;
        }
        const correlation = aa > 0 && bb > 0 ? dot / Math.sqrt(aa * bb) : 0;
        if (correlation > best + 0.025) { best = correlation; bestLag = lag; }
    }
    return best >= 0.35 && bestLag > 0
        ? { bpm: Math.round(3000 / bestLag), bpmConfidence: Math.min(1, best) }
        : { bpm: null, bpmConfidence: 0 };
}

/** Analyze at most twelve seconds; no I/O, no learned model and no audio retained. */
export function analyzePcm(pcm: Buffer): AcousticProfile | undefined {
    if (!Buffer.isBuffer(pcm) || pcm.length % 4 !== 0 || pcm.length > MAX_ACOUSTIC_SAMPLE_MS * BYTES_PER_MS) {
        throw new RangeError('Expected aligned S16LE stereo PCM of at most 12 seconds');
    }
    if (pcm.length < 1000 * BYTES_PER_MS) return undefined;
    const frames = pcm.length / 4, fftInput = new Float64Array(FFT_SIZE);
    const real = new Float64Array(FFT_SIZE), imaginary = new Float64Array(FFT_SIZE);
    const bands = [0, 0, 0, 0], chroma = Array<number>(12).fill(0), envelope: number[] = [];
    let totalEnergy = 0, peak = 0, quiet = 0, blockEnergy = 0, fftPosition = 0;
    let leftSum = 0, rightSum = 0, leftPower = 0, rightPower = 0;
    let spectralPower = 0, centroid = 0;
    const blockFrames = SAMPLE_RATE / 50;
    for (let frame = 0; frame < frames; frame++) {
        const left = pcm.readInt16LE(frame * 4) / 32768, right = pcm.readInt16LE(frame * 4 + 2) / 32768;
        const power = (left * left + right * right) / 2;
        totalEnergy += power; blockEnergy += power;
        peak = Math.max(peak, Math.abs(left), Math.abs(right));
        if (power < 0.0001) quiet++;
        if ((frame + 1) % blockFrames === 0) {
            envelope.push(Math.sqrt(blockEnergy / blockFrames)); blockEnergy = 0;
        }
        // A four-frame box filter limits high-frequency aliasing; choose the
        // stronger channel when averaging would cancel anti-phase stereo.
        leftSum += left; rightSum += right; leftPower += left * left; rightPower += right * right;
        if ((frame + 1) % 4 !== 0) continue;
        const mono = (leftSum + rightSum) / 8;
        fftInput[fftPosition++] = Math.abs(mono) < Math.max(Math.abs(leftSum), Math.abs(rightSum)) / 16
            ? (leftPower >= rightPower ? leftSum : rightSum) / 4 : mono;
        leftSum = rightSum = leftPower = rightPower = 0;
        if (fftPosition !== FFT_SIZE) continue;
        fftPosition = 0;
        spectrum(fftInput, real, imaginary);
        for (let bin = 1; bin < FFT_SIZE / 2; bin++) {
            const hz = bin * ANALYSIS_RATE / FFT_SIZE;
            const p = real[bin] ** 2 + imaginary[bin] ** 2;
            if (hz < 50) continue;
            spectralPower += p; centroid += hz * p;
            bands[hz < 250 ? 0 : hz < 1000 ? 1 : hz < 3000 ? 2 : 3] += p;
            if (hz >= 100 && hz <= 4000 &&
                p >= real[bin - 1] ** 2 + imaginary[bin - 1] ** 2 &&
                p >= real[bin + 1] ** 2 + imaginary[bin + 1] ** 2) {
                const pitch = Math.round(69 + 12 * Math.log2(hz / 440));
                chroma[((pitch % 12) + 12) % 12] += p;
            }
        }
    }
    const rms = Math.sqrt(totalEnergy / frames);
    if (rms < 0.002 || spectralPower <= 0 || quiet / frames > 0.98) return undefined;
    return Object.freeze({
        durationMs: frames / 48, rms, peak, silenceRatio: quiet / frames,
        brightness: Math.min(1, centroid / spectralPower / (ANALYSIS_RATE / 2)),
        bands: Object.freeze(normalize(bands)), chroma: Object.freeze(normalize(chroma)), ...estimateTempo(envelope)
    });
}

function cosine(a: readonly number[], b: readonly number[]): number | undefined {
    let dot = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
    return aa > 0 && bb > 0 ? Math.max(0, Math.min(1, dot / Math.sqrt(aa * bb))) : undefined;
}

/** Weighted similarity of available descriptors, not a genre, mood or identity prediction. */
export function compareAcousticProfiles(a: AcousticProfile, b: AcousticProfile): number {
    const valid = (p: AcousticProfile) => !!p && p.bands.length === 4 && p.chroma.length === 12 &&
        [...p.bands, ...p.chroma, p.brightness, p.silenceRatio, p.bpmConfidence].every(v => Number.isFinite(v) && v >= 0 && v <= 1) &&
        Number.isFinite(p.rms) && p.rms > 0 && p.rms <= 1 && (p.bpm === null || Number.isFinite(p.bpm) && p.bpm > 0);
    if (!valid(a) || !valid(b)) throw new RangeError('Invalid acoustic profile');
    const values: Array<[number | undefined, number]> = [
        [cosine(a.bands, b.bands), 0.36],
        [cosine(a.chroma, b.chroma), 0.30],
        [1 - Math.min(1, Math.abs(a.brightness - b.brightness) * 2), 0.12],
        [1 - Math.min(1, Math.abs(20 * Math.log10(a.rms / b.rms)) / 24), 0.12],
        [1 - Math.abs(a.silenceRatio - b.silenceRatio), 0.10]
    ];
    if (a.bpm !== null && b.bpm !== null && a.bpmConfidence >= 0.35 && b.bpmConfidence >= 0.35) {
        const ratio = a.bpm / b.bpm;
        const distance = Math.min(...[ratio, ratio * 2, ratio / 2].map(value => Math.abs(Math.log2(value))));
        values.push([1 - Math.min(1, distance * 2), 0.25 * Math.min(a.bpmConfidence, b.bpmConfidence)]);
    }
    let sum = 0, weight = 0;
    for (const [score, w] of values) if (score !== undefined && Number.isFinite(score)) { sum += score * w; weight += w; }
    return weight > 0 ? Math.max(0, Math.min(1, sum / weight)) : 0;
}
