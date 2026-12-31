import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import type { IFilters, NodeLinkAnimatedFilter, NodeLinkFilterTransitionObservation } from '../typings/Interfaces';
import { readStoredFilterTransitions } from '../backends/NodeLinkFilterTransitions';
import { nativeFilterSettingFields } from '../backends/FilterEventProjection';
import { readPortableFilterState, samePortableFilters } from '../backends/FilterPortability';
import { nativeAudioReconciliation, type NativeAudioReconciliation } from './NativeAudioReconciliation';

export type PlaybackReadbackStatus = 'match' | 'mismatch' | 'unknown' | 'not-applicable';
export type SharedFilterReadbackKey = 'volume' | 'equalizer' | 'karaoke' | 'timescale' | 'tremolo' | 'vibrato' | 'rotation' | 'distortion' | 'channelMix' | 'lowPass';

export interface PlaybackStateReconciliation {
    backend: 'lavalink' | 'nodelink' | 'unknown';
    version?: string;
    result: 'read' | 'unverified' | 'unavailable' | 'invalid-response' | 'busy';
    playback: {
        track: PlaybackReadbackStatus;
        volume: PlaybackReadbackStatus;
        paused: PlaybackReadbackStatus;
        position: PlaybackReadbackStatus;
        voiceConnection: PlaybackReadbackStatus;
        voiceChannel: PlaybackReadbackStatus;
    };
    filters: {
        status: PlaybackReadbackStatus;
        controls: Record<SharedFilterReadbackKey, PlaybackReadbackStatus>;
        nativeControls: Record<'echo' | 'chorus' | 'compressor' | 'highpass' | 'phaser' | 'spatial' | 'reverb' | 'flanger' | 'phonograph' | 'tesseract', PlaybackReadbackStatus>;
        transitions: Record<NodeLinkAnimatedFilter, NodeLinkFilterTransitionObservation>;
        unverified: boolean;
        suspended: boolean;
    };
    nativeAudio: NativeAudioReconciliation;
}

type Identity = Pick<Node, 'backend' | 'isNodeLink'>;
type LocalState = {
    track: { encoded: string; identifier: string; sourceName: string; position: number; length: number; isSeekable: boolean; isStream: boolean } | null;
    volume: number; paused: boolean; playing: boolean; connected: boolean; channel: string;
    filters?: IFilters; suspended: boolean;
    native: ReturnType<Player['getNativeAudioPreferences']>;
};
const filterKeys: SharedFilterReadbackKey[] = ['volume', 'equalizer', 'karaoke', 'timescale', 'tremolo', 'vibrato', 'rotation', 'distortion', 'channelMix', 'lowPass'];
const approved = new Set<string>(filterKeys);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const equal = (a: unknown, b: unknown): PlaybackReadbackStatus => a === b ? 'match' : 'mismatch';
const numericEqual = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 || Math.fround(a) === Math.fround(b);
const snowflake = (value: unknown): value is string => typeof value === 'string' && /^\d{17,20}$/.test(value);

/** Only the pinned released contracts are interpreted. */
export function supportsPlaybackReadback(node: Identity): boolean {
    return node.backend?.kind === 'lavalink' && node.backend.version === '4.3.0' && !node.isNodeLink ||
        node.backend?.kind === 'nodelink' && node.backend.version === '3.10.0' && node.isNodeLink;
}

/** Snapshot local intent only. A filter setter may change state without enqueueing a command. */
export function capturePlaybackReadback(player: Player): LocalState {
    const current = player.current, info = current?.getInfo();
    const suspended: string[] = [];
    let filters: IFilters | undefined;
    try { filters = player.filters.toPayload({ compatibleOnly: true, suspended }); } catch { /* unknown local configuration */ }
    return {
        track: current && info ? { encoded: current.encoded, identifier: info.identifier, sourceName: info.sourceName,
            position: info.position, length: info.length, isSeekable: info.isSeekable, isStream: info.isStream } : null,
        volume: player.volume, paused: player.paused, playing: player.playing, connected: player.connected, channel: player.voiceChannelId,
        filters, suspended: suspended.length !== 0, native: player.getNativeAudioPreferences()
    };
}

/** Comparison is about stored server settings, not the actual signal or an active animation. */
function remoteFilterMap(raw: unknown, nl: boolean): { map?: Record<string, unknown>; opaque: boolean; ambiguousLowPass?: boolean } {
    if (!record(raw)) return { opaque: true };
    if (!nl || Object.keys(raw).length === 0) return { map: raw, opaque: false };
    if (!record(raw.filters)) return { opaque: true };
    const opaque = Object.keys(raw).some(key => key !== 'filters');
    if (!Object.hasOwn(raw.filters, 'lowpass')) return { map: raw.filters, opaque };
    // NodeLink stores the supplied key, while its processor canonicalizes both spellings.
    // If both exist, including a pending removal, do not choose one by insertion order.
    if (Object.hasOwn(raw.filters, 'lowPass')) return { map: raw.filters, opaque: true, ambiguousLowPass: true };
    const { lowpass, ...rest } = raw.filters;
    return { map: { ...rest, lowPass: lowpass }, opaque };
}

function opaqueFilters(value: Record<string, unknown>): boolean {
    return Object.entries(value).some(([key, entry]) => !approved.has(key) &&
        !(key === 'pluginFilters' && record(entry) && Object.keys(entry).length === 0));
}

function numericConfig(value: unknown, defaults: Record<string, number>, min: number, max: number): Record<string, number> | undefined {
    if (!record(value) || Object.keys(value).some(key => !Object.hasOwn(defaults, key))) return undefined;
    const result: Record<string, number> = {};
    for (const [key, fallback] of Object.entries(defaults)) {
        const entry = Object.hasOwn(value, key) ? value[key] : fallback;
        if (!number(entry) || entry < min || entry > max) return undefined;
        result[key] = entry;
    }
    return result;
}

function compareFilter(key: SharedFilterReadbackKey, local: unknown, remote: unknown, nl: boolean): PlaybackReadbackStatus {
    if (!nl && key !== 'volume' && key !== 'equalizer' && remote === null) remote = undefined;
    if (local === undefined && remote === undefined) return 'match';
    // The released NodeLink setFilters spreads scalar entries into objects.
    // There is no verified scalar filter-volume readback there.
    if (nl && key === 'volume') return 'unknown';
    const one = (value: unknown, wire: boolean): unknown => {
        if (value === undefined) return undefined;
        if (key === 'volume') return number(value) && value >= 0 && value <= 5 ? value : null;
        if (key === 'timescale') return numericConfig(value, { speed: 1, pitch: 1, rate: 1 }, .25, 4) ?? null;
        if (key === 'lowPass') return numericConfig(value, { smoothing: nl ? 0 : 20 }, 0, Number.MAX_SAFE_INTEGER) ?? null;
        return readPortableFilterState({ [key]: value }, wire && nl, wire && !nl) ?? null;
    };
    const a = one(local, false), b = one(remote, true);
    if (a === null || b === null) return 'unknown';
    if (a === undefined || b === undefined) return 'mismatch';
    if (key === 'volume') return numericEqual(a as number, b as number) ? 'match' : 'mismatch';
    if (key === 'timescale' || key === 'lowPass') {
        const x = a as Record<string, number>, y = b as Record<string, number>;
        return Object.keys(x).every(field => numericEqual(x[field], y[field])) ? 'match' : 'mismatch';
    }
    return samePortableFilters(a as ReturnType<typeof readPortableFilterState>, b as ReturnType<typeof readPortableFilterState>) ? 'match' : 'mismatch';
}

type NativeFilterKey = keyof typeof nativeFilterSettingFields;

/** Compare only explicitly stored parameter maps, without inventing DSP defaults.
 * No transitional or runtime telemetry is interpreted as acknowledged settings. */
function compareNativeFilter(key: NativeFilterKey, local: unknown, remote: unknown): PlaybackReadbackStatus {
    const fields: readonly string[] = nativeFilterSettingFields[key];
    const valid = (value: unknown): value is Record<string, number> => record(value) &&
        Object.keys(value).length > 0 && Object.entries(value).every(([field, entry]) => fields.includes(field) && number(entry));
    if (local === undefined && remote === undefined) return 'match';
    if ((local !== undefined && !valid(local)) || (remote !== undefined && !valid(remote))) return 'unknown';
    if (local === undefined || remote === undefined) return 'mismatch';
    if (!valid(local) || !valid(remote)) return 'unknown';
    const keys = Object.keys(local);
    if (keys.length !== Object.keys(remote).length || keys.some(field => !Object.hasOwn(remote, field))) return 'unknown';
    // These are NodeLink's stored JSON settings, not floating-point DSP samples.
    return keys.every(field => local[field] === remote[field]) ? 'match' : 'mismatch';
}

function compareNativeFilters(local: LocalState, remote: Record<string, unknown> | undefined, node: Identity,
    read: boolean): PlaybackStateReconciliation['filters']['nativeControls'] {
    const keys = Object.keys(nativeFilterSettingFields) as NativeFilterKey[];
    const controls = keys.map(key => {
        let status: PlaybackReadbackStatus = 'unknown';
        if (node.backend?.kind === 'lavalink' && !node.isNodeLink) status = 'not-applicable';
        else if (read && supportsPlaybackReadback(node) && node.isNodeLink && local.filters !== undefined && remote !== undefined) {
            const localMap = local.filters as Record<string, unknown>;
            const ambiguous = [localMap, remote].some(map => Object.keys(map).some(name => name !== key && name.toLowerCase() === key));
            if (!ambiguous) {
                const a = localMap[key], b = remote[key];
                if (node.backend?.featureStatus('filter:' + key) === 'unavailable') {
                    if (a === undefined && b === undefined) status = 'not-applicable';
                } else status = compareNativeFilter(key, a, b);
            }
        }
        return [key, status];
    });
    return Object.fromEntries(controls) as PlaybackStateReconciliation['filters']['nativeControls'];
}

function compareFilters(local: LocalState, raw: unknown, node: Identity, read: boolean): PlaybackStateReconciliation['filters'] {
    const remote = remoteFilterMap(raw, node.isNodeLink);
    const known = local.filters !== undefined && remote.map !== undefined && read;
    const controls = Object.fromEntries(filterKeys.map(key => [key, known && !(key === 'lowPass' && remote.ambiguousLowPass)
        ? compareFilter(key, local.filters![key], remote.map![key], node.isNodeLink) : 'unknown'])) as Record<SharedFilterReadbackKey, PlaybackReadbackStatus>;
    const unverified = !known || remote.opaque || !!local.filters && opaqueFilters(local.filters as Record<string, unknown>) ||
        !!remote.map && opaqueFilters(remote.map);
    const states = Object.values(controls);
    const transitionBackend = node.backend?.kind === 'lavalink' && !node.isNodeLink ? 'lavalink' :
        read && node.isNodeLink && supportsPlaybackReadback(node) ? 'nodelink' : 'unknown';
    const transitions = readStoredFilterTransitions(remote.map, transitionBackend, feature => node.backend?.featureStatus(feature) === 'unavailable');
    return { status: states.includes('mismatch') ? 'mismatch' : unverified || states.includes('unknown') ? 'unknown' : 'match',
        controls, nativeControls: compareNativeFilters(local, remote.map, node, read), transitions, unverified, suspended: local.suspended };
}

function compareTrack(local: LocalState, raw: Record<string, unknown>): PlaybackReadbackStatus {
    if (!Object.hasOwn(raw, 'track') || raw.track === undefined) return 'unknown';
    if (raw.track === null) return local.track === null ? 'match' : 'mismatch';
    if (!record(raw.track) || !record(raw.track.info)) return 'unknown';
    const identity = [raw.track.encoded, raw.track.info.identifier, raw.track.info.sourceName];
    const validIdentity = (fields: unknown[]) => fields.every(field => typeof field === 'string' && field.trim().length > 0);
    if (!validIdentity(identity)) return 'unknown';
    if (!local.track) return 'mismatch';
    if (!validIdentity([local.track.encoded, local.track.identifier, local.track.sourceName])) return 'unknown';
    return raw.track.encoded === local.track.encoded && raw.track.info.identifier === local.track.identifier &&
        raw.track.info.sourceName === local.track.sourceName ? 'match' : 'mismatch';
}

export function playbackStateReconciliation(node: Identity, local: LocalState,
    result: PlaybackStateReconciliation['result'], remote?: unknown): PlaybackStateReconciliation {
    const raw = record(remote) ? remote : {};
    const state = record(raw.state) ? raw.state : {};
    const voice = record(raw.voice) ? raw.voice : {};
    const read = result === 'read';
    const track = read ? compareTrack(local, raw) : 'unknown';
    let position: PlaybackReadbackStatus = 'unknown';
    if (read) {
        if (track === 'unknown') position = 'unknown';
        else if (track !== 'match' || !local.track || !local.paused || raw.paused !== true || !local.track.isSeekable || local.track.isStream || !number(local.track.length) || local.track.length < 0) position = 'not-applicable';
        else if (record(raw.track) && record(raw.track.info) && raw.track.info.isSeekable === true && raw.track.info.isStream === false && number(raw.track.info.length) && raw.track.info.length >= 0 &&
            number(state.position) && state.position >= 0 && number(local.track.position) && local.track.position >= 0) position = Math.abs(state.position - local.track.position) <= 1000 ? 'match' : 'mismatch';
    }
    return {
        backend: node.backend?.kind ?? 'unknown', ...(node.backend?.version !== undefined ? { version: node.backend.version } : {}),
        result,
        playback: {
            track, volume: read && number(raw.volume) ? equal(local.volume, raw.volume) : 'unknown',
            paused: read && typeof raw.paused === 'boolean' ? equal(local.paused, raw.paused) : 'unknown',
            position,
            voiceConnection: read && typeof state.connected === 'boolean' ? equal(local.connected, state.connected) : 'unknown',
            voiceChannel: read && (voice.channelId === null || snowflake(voice.channelId)) ? equal(local.channel, voice.channelId) : 'unknown'
        },
        filters: compareFilters(local, raw.filters, node, read),
        nativeAudio: nativeAudioReconciliation(node, local.native, result, remote)
    };
}
