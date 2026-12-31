import type { BackendKind } from './BackendAdapter';
import type { NodeLinkExtendedPlayerUpdate } from './ProtocolContracts';

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function selector(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}
function trackDescriptor(value: unknown, requireSelector: boolean): void {
    if (!record(value)) throw new TypeError('Track update must be an object');
    const encoded = value.encoded, identifier = value.identifier;
    if (encoded !== undefined && encoded !== null && !selector(encoded)) throw new TypeError('Invalid encoded track');
    if (identifier !== undefined && !selector(identifier)) throw new TypeError('Invalid track identifier');
    if (encoded !== undefined && identifier !== undefined) throw new TypeError('Track selectors are mutually exclusive');
    if (requireSelector && encoded === undefined && identifier === undefined) throw new TypeError('Next track requires a selector');
    if (value.userData !== undefined && !record(value.userData)) throw new TypeError('Invalid track user data');
}
function numberField(value: unknown, name: string, min: number, max: number, integer: boolean): void {
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
        (integer && !Number.isSafeInteger(value)))) throw new RangeError('Invalid player ' + name);
}

/** Canonicalize deprecated selectors into v4 track.encoded/identifier for both backends.
 * Keep plugin fields opaque and do not modify caller-owned objects.
 */
export function normalizePlayerPatchFields<T extends NodeLinkExtendedPlayerUpdate>(backend: BackendKind | 'unknown', payload: T): T {
    if (!record(payload)) throw new TypeError('Invalid player update');
    const result = { ...payload };
    const hasLegacy = payload.encodedTrack !== undefined || payload.identifier !== undefined;
    if (hasLegacy) {
        if (payload.track !== undefined) throw new TypeError('Cannot combine track with deprecated selectors');
        const track = { ...(payload.encodedTrack === undefined ? {} : { encoded: payload.encodedTrack }),
            ...(payload.identifier === undefined ? {} : { identifier: payload.identifier }) };
        trackDescriptor(track, true);
        result.track = track;
        delete result.encodedTrack;
        delete result.identifier;
    } else if (result.track !== undefined) trackDescriptor(result.track, false);
    if (result.nextTrack !== undefined && result.nextTrack !== null) {
        trackDescriptor(result.nextTrack, true);
        // The native next-track route interprets encoded:null as a clear.
        if (result.nextTrack.encoded === null) result.nextTrack = null;
    }
    if (result.startTime !== undefined) {
        if (result.position === undefined) result.position = result.startTime;
        delete result.startTime;
    }
    const integer = backend === 'lavalink';
    numberField(result.position, 'position', 0, Number.MAX_SAFE_INTEGER, integer);
    if (result.endTime !== null) numberField(result.endTime, 'endTime', integer ? 1 : 0, Number.MAX_SAFE_INTEGER, integer);
    numberField(result.volume, 'volume', 0, 1000, integer);
    for (const name of ['paused', 'loudnessNormalizer'] as const) {
        if (result[name] !== undefined && typeof result[name] !== 'boolean') throw new TypeError('Invalid player ' + name);
    }
    if (result.filters !== undefined && !record(result.filters)) throw new TypeError('Invalid player filters');
    if (result.voice !== undefined && !record(result.voice)) throw new TypeError('Invalid player voice');
    return result;
}
