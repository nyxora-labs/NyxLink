import type { IFilters, IFadingOptions, NodeLinkFilterPayload, NodeLinkFadingOptions } from '../typings/Interfaces';
import { normalizePlayerPatchFields } from './PlayerPatchFields';
import { validateNodeLinkFading } from './NodeLinkFading';
import { validateFilterTransitions } from './NodeLinkFilterTransitions';
import { FeatureUnavailableError } from '../errors/FeatureUnavailableError';
import type { BackendKind } from './BackendAdapter';
import { normalizeCrossfade, type CrossfadeOptions } from './NodeLinkContracts';

export interface PlayerTrackUpdate {
    encoded?: string | null;
    identifier?: string;
    userData?: Record<string, unknown>;
}
export interface PlayerVoiceUpdate {
    sessionId: string;
    token: string;
    endpoint: string;
    channelId?: string;
}
export interface CommonPlayerUpdate {
    track?: PlayerTrackUpdate;
    /** Deprecated v4 field; prefer track.encoded. */
    encodedTrack?: string | null;
    /** Deprecated v4 field; prefer track.identifier. */
    identifier?: string;
    position?: number;
    endTime?: number | null;
    volume?: number;
    paused?: boolean;
    filters?: IFilters;
    voice?: PlayerVoiceUpdate;
}
export interface NodeLinkPlayerUpdate extends CommonPlayerUpdate {
    track?: PlayerTrackUpdate & { audioTrackId?: string; language?: string | null };
    nextTrack?: { encoded: string; userData?: Record<string, unknown>; audioTrackId?: string | null; language?: string | null } | null;
    fading?: IFadingOptions;
    crossfade?: CrossfadeOptions;
    loudnessNormalizer?: boolean;
    /** NodeLink auto-ducking toggle; distinct from fading.ducking configuration. */
    ducking?: boolean;
}
/** The extensible boundary preserves plugin fields and legacy raw payload callers. */
export type PlayerUpdatePayload = NodeLinkPlayerUpdate & Record<string, unknown>;
export type NodeLinkNextTrackUpdate = ({ encoded: string | null; identifier?: never } | { identifier: string; encoded?: never }) & {
    userData?: Record<string, unknown>;
    audioTrackId?: string | null;
    language?: string | null;
};
export type NodeLinkExtendedPlayerUpdate = Omit<NodeLinkPlayerUpdate, 'filters' | 'fading' | 'nextTrack'> & {
    filters?: NodeLinkFilterPayload;
    fading?: NodeLinkFadingOptions;
    /** Native NodeLink alias; normalized to position before transport. */
    startTime?: number;
    nextTrack?: NodeLinkNextTrackUpdate | null;
} & Record<string, unknown>;
export type SessionUpdateResponse = { resuming: boolean; timeout: number };
/** Player updates may return a complete player or a partial acknowledgment. */
export type PlayerUpdateAcknowledgement = Record<string, unknown> & {
    guildId?: string;
    volume?: number;
    paused?: boolean;
    state?: { position: number } & Record<string, unknown>;
    track?: { encoded: string | null; userData?: Record<string, unknown> } & Record<string, unknown> | null;
};

const extensionFields = ['fading', 'nextTrack', 'loudnessNormalizer', 'crossfade', 'ducking'] as const;
export const nodeLinkPlayerFeatures = Object.freeze([...extensionFields, 'audioTrackId'] as const);

/** Both adapters use the same wire protocol, with explicit backend-only fields. */
export function preparePlayerUpdate<T extends NodeLinkExtendedPlayerUpdate>(
    backend: BackendKind | 'unknown',
    payload: T,
    channelId?: string,
    unavailable?: (feature: string) => boolean,
): T {
    const result = normalizePlayerPatchFields(backend, payload);
    const extensions: string[] = extensionFields.filter(field => result[field] !== undefined);
    const audioTracks = [result.track, payload.nextTrack];
    if (audioTracks.some(track => track?.audioTrackId !== undefined || track?.language !== undefined)) extensions.push('audioTrackId');
    for (const feature of extensions) {
        if (backend !== 'nodelink' || unavailable?.(feature)) throw new FeatureUnavailableError(feature, backend);
    }
    if (payload.ducking !== undefined && typeof payload.ducking !== 'boolean') throw new TypeError('Invalid ducking toggle');
    if (payload.loudnessNormalizer !== undefined && typeof payload.loudnessNormalizer !== 'boolean') throw new TypeError('Invalid loudness normalizer state');
    for (const track of audioTracks) {
        if (track?.audioTrackId !== undefined && track.audioTrackId !== null && typeof track.audioTrackId !== 'string') throw new TypeError('Invalid audio track ID');
        if (track?.language !== undefined && track.language !== null && typeof track.language !== 'string') throw new TypeError('Invalid track language');
    }
    validateFilterTransitions(payload.filters, backend, unavailable);
    if (payload.fading !== undefined) {
        validateNodeLinkFading(payload.fading);
        result.fading = structuredClone(payload.fading);
    }
    if (payload.crossfade !== undefined) result.crossfade = normalizeCrossfade(payload.crossfade);
    if (payload.voice) {
        const voice = { ...payload.voice };
        if (backend === 'nodelink' && (!voice.sessionId || !voice.token || !voice.endpoint)) {
            throw new Error('voice payload requires sessionId, token, and endpoint.');
        }
        if (!voice.channelId && channelId) voice.channelId = channelId;
        result.voice = voice;
    }
    return result;
}
