import type { Node } from '../entities/Node';
import type { IFilters } from '../typings/Interfaces';
import { awaitWithAbort } from '../tracks/AbortableLookup';
import { validatePlayerRead } from './ProtocolValidation';

type StaticFilters = { equalizer?: { band: number; gain: number }[]; channelMix?: Record<string, number> };
const mixDefaults = { leftToLeft: 1, leftToRight: 0, rightToLeft: 0, rightToRight: 1 } as const;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const finiteRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const approved = new Set(['equalizer', 'channelMix']);

/** Normalize the released wire shapes without interpreting transition or plugin
 * state. Only the explicitly approved static configuration is portable. */
export function readPortableFilterState(value: unknown, nodeLinkWire = false, lavalinkWire = false): StaticFilters | undefined {
    if (!record(value)) return undefined;
    if (nodeLinkWire && 'filters' in value) {
        if (Object.keys(value).length !== 1 || !record(value.filters)) return undefined;
        value = value.filters;
    }
    if (!record(value)) return undefined;
    const result: StaticFilters = {};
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
            if (!record(raw) || Object.keys(raw).some(field => !Object.prototype.hasOwnProperty.call(mixDefaults, field))) return undefined;
            const normalized: Record<string, number> = {};
            for (const [field, fallback] of Object.entries(mixDefaults)) {
                const entry = Object.prototype.hasOwnProperty.call(raw, field) ? raw[field] : fallback;
                if (!finiteRange(entry, 0, 1)) return undefined;
                normalized[field] = entry;
            }
            result.channelMix = normalized;
        }
    }
    return result;
}

export function samePortableFilters(a: StaticFilters | undefined, b: StaticFilters | undefined): boolean {
    if (!a || !b || Boolean(a.equalizer) !== Boolean(b.equalizer) || Boolean(a.channelMix) !== Boolean(b.channelMix)) return false;
    const close = (x: number, y: number) => Math.abs(x - y) <= 1e-6;
    if (a.equalizer && b.equalizer) {
        if (a.equalizer.length !== b.equalizer.length || a.equalizer.some((band, i) =>
            band.band !== b.equalizer![i].band || !close(band.gain, b.equalizer![i].gain))) return false;
    }
    if (a.channelMix && b.channelMix && Object.keys(mixDefaults).some(key => !close(a.channelMix![key], b.channelMix![key]))) return false;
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
export async function confirmPortableFilters(target: Node, guildId: string, expected: StaticFilters,
    signal: AbortSignal): Promise<boolean> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
    try {
        const raw = await awaitWithAbort(Promise.resolve().then(() => target.rest.getPlayer(guildId, { signal: deadline, timeoutMs: 2000 })), deadline);
        if (!raw) return false;
        validatePlayerRead(raw, guildId);
        return samePortableFilters(expected, readPortableFilterState(raw.filters, target.isNodeLink, !target.isNodeLink));
    } catch { return false; }
}
