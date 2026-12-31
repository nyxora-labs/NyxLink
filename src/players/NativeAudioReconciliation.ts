import { isDeepStrictEqual } from 'node:util';
import type { Node } from '../entities/Node';
import type { IPlayerConfig, NodeLinkFadingOptions } from '../typings/Interfaces';
import { normalizeNodeLinkFading } from '../backends/NodeLinkFading';
import { normalizeCrossfade, type CrossfadeOptions } from '../backends/NodeLinkContracts';

export type NativeAudioReadbackStatus = 'unconfigured' | 'unsupported' | 'unobservable' | 'unknown' | 'match' | 'mismatch';

export interface NativeAudioReconciliation {
    backend: 'lavalink' | 'nodelink' | 'unknown';
    version?: string;
    result: 'read' | 'unsupported' | 'unverified' | 'unavailable' | 'invalid-response' | 'busy';
    controls: {
        fading: NativeAudioReadbackStatus;
        crossfade: NativeAudioReadbackStatus;
        loudnessNormalizer: NativeAudioReadbackStatus;
        ducking: NativeAudioReadbackStatus;
        nextTrack: NativeAudioReadbackStatus;
    };
}

type NodeIdentity = Pick<Node, 'backend' | 'isNodeLink'>;
type Preferences = Pick<IPlayerConfig, 'fading' | 'crossfade' | 'loudnessNormalizer' | 'ducking'>;
const sections = ['trackStart', 'trackEnd', 'trackStop', 'seek', 'pause', 'resume'] as const;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Materialize only the pinned 3.10.0 sanitizer defaults for comparison. Never a write payload. */
function expectedFading(value: NodeLinkFadingOptions): NodeLinkFadingOptions {
    const result: NodeLinkFadingOptions = { enabled: value.enabled ?? false };
    for (const key of sections) {
        const section = value[key];
        result[key] = { duration: section?.duration ?? 0, curve: section?.curve ?? 'linear', type: section?.type ?? 'volume' };
    }
    if (value.ducking !== undefined) result.ducking = {
        enabled: value.ducking.enabled ?? false, duration: value.ducking.duration ?? 500,
        targetVolume: value.ducking.targetVolume ?? 0.3, curve: value.ducking.curve ?? 'linear'
    };
    return result;
}

function expectedCrossfade(value: CrossfadeOptions): Required<CrossfadeOptions> {
    return {
        enabled: value.enabled, duration: value.duration ?? 5000, curve: value.curve ?? 'sinusoidal',
        mode: value.mode ?? 'preload', minBufferMs: value.minBufferMs ?? 250, bufferMs: value.bufferMs ?? 0
    };
}

function compareFading(preference: NodeLinkFadingOptions, remote: unknown): NativeAudioReadbackStatus {
    try {
        const actual = normalizeNodeLinkFading(remote);
        // Never fill missing fields in the remote observation with request defaults.
        if (actual.enabled === undefined || sections.some(key => actual[key]?.duration === undefined ||
            actual[key]?.type === undefined || actual[key]?.curve === undefined) ||
            actual.ducking !== undefined && (actual.ducking.enabled === undefined || actual.ducking.duration === undefined ||
                actual.ducking.targetVolume === undefined || actual.ducking.curve === undefined)) return 'unknown';
        return isDeepStrictEqual(expectedFading(preference), actual) ? 'match' : 'mismatch';
    } catch { return 'unknown'; }
}

function compareCrossfade(preference: CrossfadeOptions, remote: unknown): NativeAudioReadbackStatus {
    try {
        const actual = normalizeCrossfade(remote);
        if (actual.duration === undefined || actual.curve === undefined || actual.mode === undefined ||
            actual.minBufferMs === undefined || actual.bufferMs === undefined) return 'unknown';
        return isDeepStrictEqual(expectedCrossfade(preference), actual) ? 'match' : 'mismatch';
    } catch { return 'unknown'; }
}

/** The released player JSON exposes fading, crossfade and loudnessNormalizer,
 * not top-level ducking or nextTrack. No capability is inferred from missing fields. */
export function nativeAudioReadbackContract(node: NodeIdentity): 'read' | 'unsupported' | 'unverified' {
    if (node.backend?.kind === 'lavalink') return 'unsupported';
    return node.isNodeLink && node.backend?.kind === 'nodelink' && node.backend.version === '3.10.0'
        ? 'read' : 'unverified';
}

export function nativeAudioReconciliation(node: NodeIdentity, preferences: Preferences,
    result: NativeAudioReconciliation['result'], remote?: unknown): NativeAudioReconciliation {
    const contract = nativeAudioReadbackContract(node);
    const raw = object(remote) ? remote : {};
    const effective = contract === 'read' ? result : contract;
    const field = (key: 'fading' | 'crossfade' | 'loudnessNormalizer' | 'ducking' | 'nextTrack'): NativeAudioReadbackStatus => {
        if (contract === 'unsupported' || node.backend?.featureStatus(key) === 'unavailable') return 'unsupported';
        if (contract !== 'read') return 'unknown';
        if (key === 'ducking' || key === 'nextTrack') return 'unobservable';
        const desired = preferences[key];
        if (desired === undefined) return 'unconfigured';
        if (effective !== 'read') return 'unknown';
        if (key === 'fading') return compareFading(preferences.fading!, raw.fading);
        if (key === 'crossfade') return compareCrossfade(preferences.crossfade!, raw.crossfade);
        return typeof raw.loudnessNormalizer !== 'boolean' ? 'unknown'
            : raw.loudnessNormalizer === preferences.loudnessNormalizer ? 'match' : 'mismatch';
    };
    return {
        backend: node.backend?.kind ?? 'unknown',
        ...(node.backend?.version !== undefined ? { version: node.backend.version } : {}),
        result: effective,
        controls: { fading: field('fading'), crossfade: field('crossfade'), loudnessNormalizer: field('loudnessNormalizer'), ducking: field('ducking'), nextTrack: field('nextTrack') }
    };
}
