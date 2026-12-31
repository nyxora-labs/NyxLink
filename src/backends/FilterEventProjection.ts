import type { IFilters } from '../typings/Interfaces';

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

// Only fields that are actual SDK audio settings may enter the Filters
// instance. NodeLink 3.10 nests settings under filters, wraps equalizer in
// {bands}, and emits {_disabled, transition} during removal. Transition state
// is server-owned telemetry, not a value to replay to a different backend.
/** Explicit SDK settings shared with NodeLink stored-configuration diagnostics. */
export const nativeFilterSettingFields = {
    echo: ['delay','feedback','mix'],
    chorus: ['rate','depth','delay','mix','feedback'],
    compressor: ['threshold','ratio','attack','release','gain','makeupGain'],
    highpass: ['smoothing'],
    phaser: ['stages','rate','depth','feedback','mix','minFrequency','maxFrequency','delay'],
    spatial: ['depth','rate','x','y','z'],
    reverb: ['roomSize','damping','wetLevel','dryLevel','width','mix'],
    flanger: ['rate','depth','feedback','delay','mix'],
    phonograph: ['frequency','depth','crackle','flutter','room','micAgc','drive'],
    tesseract: ['rotationHz'],
} as const;

const numericFields = {
    karaoke: ['level','monoLevel','filterBand','filterWidth'],
    timescale: ['speed','pitch','rate'],
    tremolo: ['frequency','depth'],
    vibrato: ['frequency','depth'],
    rotation: ['rotationHz'],
    distortion: ['sinOffset','sinScale','cosOffset','cosScale','tanOffset','tanScale','offset','scale'],
    channelMix: ['leftToLeft','leftToRight','rightToLeft','rightToRight'],
    lowPass: ['smoothing'],
    ...nativeFilterSettingFields,
} as const;
const keys = ['volume','equalizer','pluginFilters', ...Object.keys(numericFields)] as const;

/** A detached patch; omitted/invalid keys leave existing client intent alone.
 * Explicit null or disabled entries clear the corresponding direct setting.
 * Raw event observers still receive the native payload, including transitions.
 */
export function projectFilterEvent(value: unknown): Partial<IFilters> | undefined {
    if (!record(value)) return undefined;
    const source = Object.hasOwn(value, 'filters') ? value.filters : value;
    if (!record(source)) return undefined;
    const result: Record<string, unknown> = {};
    for (const key of keys) {
        // NodeLink names its lowpass processor in lowercase; SDK keeps Lavalink's lowPass spelling.
        if (key === 'lowPass' && Object.hasOwn(source, 'lowPass') && Object.hasOwn(source, 'lowpass')) continue;
        const wireKey = key === 'lowPass' && !Object.hasOwn(source, key) ? 'lowpass' : key;
        if (!Object.hasOwn(source, wireKey)) continue;
        const item = source[wireKey];
        if (item === null || (record(item) && item._disabled === true)) {
            result[key] = undefined;
            continue;
        }
        if (key === 'volume') {
            if (finite(item) && item >= 0 && item <= 5) result[key] = item;
        } else if (key === 'equalizer') {
            const bands = record(item) ? item.bands : item;
            if (!Array.isArray(bands) || bands.length > 15 || !bands.every(band => record(band) &&
                typeof band.band === 'number' && Number.isInteger(band.band) && band.band >= 0 && band.band <= 14 &&
                finite(band.gain) && band.gain >= -0.25 && band.gain <= 1)) continue;
            result[key] = bands.map(band => ({ band: band.band, gain: band.gain }));
        } else if (key === 'pluginFilters') {
            if (record(item)) result[key] = structuredClone(Object.fromEntries(Object.entries(item)
                .filter(([name]) => !['__proto__','constructor','prototype'].includes(name))));
        } else if (record(item)) {
            const fields = numericFields[key as keyof typeof numericFields];
            const projected: Record<string, number> = {};
            let invalid = false;
            for (const field of fields) {
                if (!Object.hasOwn(item, field)) continue;
                const candidate = item[field];
                if (!finite(candidate) || (key === 'timescale' && candidate < 0)) { invalid = true; break; }
                projected[field] = candidate;
            }
            if (!invalid && Object.keys(projected).length > 0) result[key] = projected;
        }
    }
    return result as Partial<IFilters>;
}
