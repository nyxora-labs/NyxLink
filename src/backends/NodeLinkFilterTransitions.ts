import type { IFilters, NodeLinkAnimatedFilter, NodeLinkFilterPayload, NodeLinkFilterTransition, NodeLinkFilterTransitionObservation, NodeLinkFilterTransitions } from '../typings/Interfaces';
import { FeatureUnavailableError } from '../errors/FeatureUnavailableError';

const filterKeys = ['equalizer', 'karaoke', 'timescale', 'tremolo', 'vibrato', 'rotation', 'distortion', 'channelMix', 'lowPass', 'echo', 'chorus', 'compressor', 'highpass', 'phaser', 'spatial', 'reverb', 'flanger', 'phonograph', 'tesseract'] as const satisfies readonly NodeLinkAnimatedFilter[];
const keys = new Set<string>(filterKeys);

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTransition(value: unknown): NodeLinkFilterTransition {
    if (!record(value) || typeof value.durationMs !== 'number' || !Number.isSafeInteger(value.durationMs) || value.durationMs < 0 ||
        (value.curve !== undefined && value.curve !== 'linear' && value.curve !== 'exponential' && value.curve !== 'sinusoidal') ||
        Object.keys(value).some(key => key !== 'durationMs' && key !== 'curve')) {
        throw new TypeError('Invalid NodeLink filter transition');
    }
    return { durationMs: value.durationMs, ...(value.curve === undefined ? {} : { curve: value.curve }) };
}

function requireNative(backend: string, unavailable?: (feature: string) => boolean, key?: string): void {
    if (backend !== 'nodelink' || unavailable?.('filter:transition') || (key && unavailable?.('filter:' + key.toLowerCase()))) {
        throw new FeatureUnavailableError('filter:transition', backend);
    }
}

/** Build detached one-application wire metadata, never modifying stored filter intent. */
export function animateFilterPayload(payload: IFilters, transitions: NodeLinkFilterTransitions, backend: string,
    unavailable?: (feature: string) => boolean): NodeLinkFilterPayload {
    if (!record(transitions)) throw new TypeError('Invalid NodeLink filter transitions');
    const result: NodeLinkFilterPayload = structuredClone(payload);
    for (const [name, value] of Object.entries(transitions)) {
        if (!keys.has(name)) throw new TypeError('Unknown animated filter: ' + name);
        requireNative(backend, unavailable, name);
        const key = name as NodeLinkAnimatedFilter;
        const transition = normalizeTransition(value);
        const settings = payload[key];
        if (settings === undefined) throw new TypeError('Cannot animate an absent filter: ' + name);
        if (key === 'equalizer') {
            if (!Array.isArray(settings)) throw new TypeError('Invalid animated equalizer');
            result.equalizer = { bands: structuredClone(settings), transition };
        } else {
            if (!record(settings)) throw new TypeError('Invalid animated filter: ' + name);
            Object.assign(result, { [key]: { ...structuredClone(settings), transition } });
        }
    }
    return result;
}

/** Reject backend-specific animation before REST even for direct player updates. */
export function validateFilterTransitions(payload: unknown, backend: string, unavailable?: (feature: string) => boolean): void {
    if (!record(payload)) return;
    // Native raw callers can use nested filters and lowercase lowpass.
    const source = record(payload.filters) ? payload.filters : payload;
    for (const key of [...filterKeys, 'lowpass'] as const) {
        if (!Object.hasOwn(source, key)) continue;
        const value = source[key];
        if (!record(value)) continue;
        const wrappedEqualizer = key === 'equalizer' && Object.hasOwn(value, 'bands');
        if (wrappedEqualizer || Object.hasOwn(value, 'transition')) {
            requireNative(backend, unavailable, key);
            if (wrappedEqualizer && !Array.isArray(value.bands)) throw new TypeError('Invalid animated equalizer');
            if (Object.hasOwn(value, 'transition')) normalizeTransition(value.transition);
        }
    }
}

/** Explicit transition instructions are not part of replayable filter settings. */
export function rejectStoredFilterTransitions(payload: IFilters): void {
    for (const key of filterKeys) {
        const value = payload[key];
        if (record(value) && Object.hasOwn(value, 'transition')) throw new TypeError('Use Filters.apply({ transitions }) for animation');
    }
}

/** Observe the serialized request metadata only. NodeLink may retain transition
 * settings after animation ends; a removal marker does not prove audible DSP state. */
export function readStoredFilterTransitions(map: Record<string, unknown> | undefined,
    backend: 'nodelink' | 'lavalink' | 'unknown', unavailable?: (feature: string) => boolean):
    Record<NodeLinkAnimatedFilter, NodeLinkFilterTransitionObservation> {
    const observe = (key: NodeLinkAnimatedFilter): NodeLinkFilterTransitionObservation => {
        if (backend === 'lavalink') return { state: 'not-applicable' };
        if (backend !== 'nodelink' || map === undefined) return { state: 'unknown' };
        if (Object.keys(map).some(name => name !== key && name.toLowerCase() === key.toLowerCase())) return { state: 'unknown' };
        const entry = map[key];
        if (unavailable?.('filter:transition') || unavailable?.('filter:' + key.toLowerCase())) {
            return { state: entry === undefined ? 'not-applicable' : 'unknown' };
        }
        if (!Object.hasOwn(map, key)) return { state: 'none' };
        if (!record(entry) || (Object.hasOwn(entry, '_disabled') && typeof entry._disabled !== 'boolean')) return { state: 'unknown' };
        if (Object.hasOwn(entry, 'transition')) {
            try {
                const transition = normalizeTransition(entry.transition);
                return entry._disabled === true ? { state: 'removal-marker', transition } : { state: 'stored', transition };
            } catch { return { state: 'unknown' }; }
        }
        return { state: entry._disabled === true ? 'removal-marker' : 'none' };
    };
    return Object.fromEntries(filterKeys.map(key => [key, observe(key)])) as Record<NodeLinkAnimatedFilter, NodeLinkFilterTransitionObservation>;
}
