import type { Node } from '../entities/Node';
import type { IFilters } from '../typings/Interfaces';
import { awaitWithAbort } from '../tracks/AbortableLookup';
import { validatePlayerRead } from './ProtocolValidation';

type NumericFilter = 'channelMix' | 'karaoke' | 'distortion' | 'tremolo' | 'vibrato' | 'rotation';
type PortableFilters = { equalizer?: { band: number; gain: number }[] } & Partial<Record<NumericFilter, Record<string, number>>>;

type FieldRule = { min: number; max: number; defaultValue?: number };
const range = (min: number, max: number, defaultValue?: number): FieldRule => ({ min, max, defaultValue });
/** Shared, conservative parameter bounds, not claims about every upstream
 * supported value. Missing modulation parameters cannot use shared defaults:
 * Lavalink defaults to 2 Hz / 0.5, whereas NodeLink defaults to zero. */
const numericRules: Record<NumericFilter, Record<string, FieldRule>> = {
    channelMix: { leftToLeft: range(0, 1, 1), leftToRight: range(0, 1, 0), rightToLeft: range(0, 1, 0), rightToRight: range(0, 1, 1) },
    karaoke: { level: range(0, 1, 1), monoLevel: range(0, 1, 1), filterBand: range(20, 20000, 220), filterWidth: range(1, 10000, 100) },
    distortion: {
        sinOffset: range(-4, 4, 0), sinScale: range(-4, 4, 1), cosOffset: range(-4, 4, 0), cosScale: range(-4, 4, 1),
        tanOffset: range(-4, 4, 0), tanScale: range(-4, 4, 1), offset: range(-4, 4, 0), scale: range(-4, 4, 1),
    },
    tremolo: { frequency: range(.01, 14), depth: range(.01, 1) },
    vibrato: { frequency: range(.01, 14), depth: range(.01, 1) },
    rotation: { rotationHz: range(0, 10, 0) },
};
const modulation = ['tremolo', 'vibrato', 'rotation'] as const;

export function hasPortableModulation(filters: PortableFilters): boolean {
    return modulation.some(key => filters[key] !== undefined);
}
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const finiteRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const approved = new Set(['equalizer', ...Object.keys(numericRules)]);

/** Normalize the released wire shapes without interpreting transition or plugin
 * state. Only explicitly approved parameter configurations are portable. */
export function readPortableFilterState(value: unknown, nodeLinkWire = false, lavalinkWire = false): PortableFilters | undefined {
    if (!record(value)) return undefined;
    if (nodeLinkWire && 'filters' in value) {
        if (Object.keys(value).length !== 1 || !record(value.filters)) return undefined;
        value = value.filters;
    }
    if (!record(value)) return undefined;
    const result: PortableFilters = {};
    for (const [key, raw] of Object.entries(value)) {
        if (lavalinkWire && key === 'pluginFilters' && record(raw) && Object.keys(raw).length === 0) continue;
        if (!approved.has(key)) return undefined;
        if (key === 'equalizer') {
            let bands = raw;
            if (nodeLinkWire && record(raw)) {
                if (Object.keys(raw).length !== 1 || !('bands' in raw)) return undefined;
                bands = raw.bands;
            }
            if (!Array.isArray(bands) || bands.length > 15) return undefined;
            const seen = new Set<number>();
            const normalized: {band: number; gain: number}[] = [];
            for (const band of bands) {
                if (!record(band) || Object.keys(band).length !== 2 || !Number.isInteger(band.band) ||
                    !finiteRange(band.band, 0, 14) || !finiteRange(band.gain, -.25, 1) || seen.has(band.band)) return undefined;
                seen.add(band.band);
                normalized.push({ band: band.band, gain: band.gain });
            }
            result.equalizer = normalized.sort((a, b) => a.band - b.band);
        } else {
            const name = key as NumericFilter;
            const rules = numericRules[name];
            if (!record(raw) || Object.keys(raw).some(field => !Object.prototype.hasOwnProperty.call(rules, field))) return undefined;
            const normalized: Record<string, number> = {};
            for (const [field, rule] of Object.entries(rules)) {
                const entry = Object.prototype.hasOwnProperty.call(raw, field) ? raw[field] : rule.defaultValue;
                const min = lavalinkWire ? Math.min(rule.min, Math.fround(rule.min)) : rule.min;
                const max = lavalinkWire ? Math.max(rule.max, Math.fround(rule.max)) : rule.max;
                if (!finiteRange(entry, min, max)) return undefined;
                // NodeLink's released rotation activation threshold is 0.001 Hz.
                // Do not admit ambiguous near-zero or negative rotation.
                if (name === 'rotation' && entry !== 0 && entry < (lavalinkWire ? Math.fround(.01) : .01)) return undefined;
                normalized[field] = entry;
            }
            result[name] = normalized;
        }
    }
    return result;
}

export function samePortableFilters(a: PortableFilters | undefined, b: PortableFilters | undefined): boolean {
    if (!a || !b || Boolean(a.equalizer) !== Boolean(b.equalizer)) return false;
    // Lavalink serializes several parameters as float, NodeLink as number.
    // Accept equivalent Float32 representations, not arbitrary relative drift.
    const close = (x: number, y: number) => Math.abs(x - y) <= 1e-6 || Math.fround(x) === Math.fround(y);
    if (a.equalizer && b.equalizer) {
        if (a.equalizer.length !== b.equalizer.length || a.equalizer.some((band, i) =>
            band.band !== b.equalizer![i].band || !close(band.gain, b.equalizer![i].gain))) return false;
    }
    for (const name of Object.keys(numericRules) as NumericFilter[]) {
        const x = a[name], y = b[name];
        if (Boolean(x) !== Boolean(y) || x && y && Object.keys(numericRules[name]).some(field => !close(x[field], y[field]))) return false;
    }
    return true;
}

/** Both releases must advertise the particular approved filter, not merely
 * identify as a backend that normally implements it. */
export function inspectCrossBackendFilters(payload: IFilters, source: Node, target: Node): { portable: boolean; transferable: string[]; blocked: string[] } {
    const transferable: string[] = [], blocked: string[] = [];
    for (const [key, value] of Object.entries(payload)) {
        const feature = 'filter:' + key.toLowerCase();
        if (approved.has(key) && readPortableFilterState({ [key]: value }) &&
            source.backend?.supports(feature) === true && target.backend?.supports(feature) === true) transferable.push(key);
        else blocked.push(key);
    }
    return { portable: blocked.length === 0, transferable, blocked };
}

/** Check the destination's configured state after restoration. This is not an
 * audio/DSP sample comparison, and no raw GET response is returned or logged. */
export async function confirmPortableFilters(target: Node, guildId: string, expected: PortableFilters,
    signal: AbortSignal): Promise<boolean> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
    try {
        const raw = await awaitWithAbort(Promise.resolve().then(() => target.rest.getPlayer(guildId, { signal: deadline, timeoutMs: 2000 })), deadline);
        if (!raw) return false;
        validatePlayerRead(raw, guildId);
        return samePortableFilters(expected, readPortableFilterState(raw.filters, target.isNodeLink, !target.isNodeLink));
    } catch { return false; }
}
