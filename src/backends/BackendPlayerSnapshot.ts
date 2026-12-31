import type { IFilters } from '../typings/Interfaces';
import type { BackendKind } from './BackendAdapter';
import { projectFilterEvent } from './FilterEventProjection';
import { validatePlayerRead, ProtocolResponseError } from './ProtocolValidation';

export interface BackendPlayerTrackSnapshot {
    identifier: string;
    sourceName: string;
    title: string;
    author: string;
    length: number;
    position: number;
    isSeekable: boolean;
    isStream: boolean;
}

export interface BackendPlayerSnapshot {
    backend: BackendKind;
    guildId: string;
    track: BackendPlayerTrackSnapshot | null;
    volume: number;
    paused: boolean;
    state: { time: number; position: number; connected: boolean; ping: number };
    voiceChannelId?: string | null;
    filters?: Partial<IFilters>;
    loudnessNormalizer?: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function invalid(field: string): never { throw new ProtocolResponseError('player snapshot', field); }

/** Observation only: never copy voice credentials, opaque encodings, arbitrary user/plugin
 * metadata or server-owned animation state into dashboard data.
 */
export function readBackendPlayerSnapshot(backend: BackendKind, value: unknown, guildId?: string): BackendPlayerSnapshot {
    validatePlayerRead(value, guildId);
    const remote = value as unknown as Record<string, unknown>;
    const state = value.state;
    if (!Number.isSafeInteger(state.time) || state.time < 0 || typeof state.connected !== 'boolean' ||
        typeof state.ping !== 'number' || !Number.isFinite(state.ping) || state.ping < -1) return invalid('player state');
    if (!Object.hasOwn(remote, 'track')) return invalid('missing track');
    let track: BackendPlayerTrackSnapshot | null = null;
    if (value.track) {
        const info = value.track.info;
        track = { identifier: info.identifier, sourceName: info.sourceName, title: info.title,
            author: info.author, length: info.length, position: info.position, isSeekable: info.isSeekable, isStream: info.isStream };
    }
    const result: BackendPlayerSnapshot = { backend, guildId: value.guildId, track, volume: value.volume,
        paused: value.paused, state: { time: state.time, position: state.position, connected: state.connected, ping: state.ping } };
    if (record(remote.voice) && Object.hasOwn(remote.voice, 'channelId')) {
        const channel = remote.voice.channelId;
        if (channel !== null && (typeof channel !== 'string' || !/^\d{17,20}$/.test(channel))) return invalid('voice channel');
        result.voiceChannelId = channel;
    }
    if (remote.filters !== undefined) {
        const filters = projectFilterEvent(remote.filters);
        if (!filters) return invalid('filters');
        delete filters.pluginFilters;
        result.filters = filters;
    }
    if (backend === 'nodelink' && remote.loudnessNormalizer !== undefined) {
        if (typeof remote.loudnessNormalizer !== 'boolean') return invalid('loudness normalizer');
        result.loudnessNormalizer = remote.loudnessNormalizer;
    }
    return result;
}

