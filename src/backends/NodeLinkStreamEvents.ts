/** Native NodeLink 3.10.0 stream events. Only the projected fields are exposed. */
export interface NodeLinkStreamTrackReference {
    encoded: string;
    identifier?: string;
    sourceName?: string;
}
export interface NodeLinkIcyMetadata {
    receivedAt: number;
    icy: {
        name: string | null;
        description: string | null;
        genre: string | null;
        url: string | null;
        bitrate: string | null;
    };
    metadata: {
        raw: string;
        streamTitle: string | null;
        streamUrl: string | null;
        fields: Record<string, string>;
    };
}
export interface NodeLinkEternalBoxMetadata {
    id: string;
    service?: string | null;
    analysisSummary?: Partial<Record<'durationMs' | 'beats' | 'bars' | 'sections' | 'tatums' | 'segments', number | null>> | null;
    spotify?: (Partial<Record<'id' | 'url' | 'isrc' | 'artworkUrl' | 'previewUrl', string | null>> & { durationMs?: number | null }) | null;
    links?: Partial<Record<'jukeboxPage' | 'analysisUrl' | 'streamUrl' | 'ogAudioSource' | 'spotifyUrl', string | null>>;
}
export type NodeLinkStreamObservation = {
    guildId: string;
    track: NodeLinkStreamTrackReference;
    kind: 'icy';
    stream: NodeLinkIcyMetadata;
} | {
    guildId: string;
    track: NodeLinkStreamTrackReference;
    kind: 'eternalBoxInfo';
    eternalbox: NodeLinkEternalBoxMetadata;
} | {
    guildId: string;
    track: NodeLinkStreamTrackReference;
    kind: 'eternalBoxJump';
    eternalbox: { id: string; fromBeat: number; toBeat: number; type: 'jump' | 'loop' };
};

const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 8192): v is string => typeof v === 'string' && v.length <= max;
const nullable = (v: unknown): v is string | null => v === null || text(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function trackReference(v: unknown): NodeLinkStreamTrackReference | undefined {
    if (!obj(v) || !text(v.encoded, 1048576) || !v.encoded) return;
    const result: NodeLinkStreamTrackReference = { encoded: v.encoded };
    if (obj(v.info)) {
        if (text(v.info.identifier)) result.identifier = v.info.identifier;
        if (text(v.info.sourceName, 256)) result.sourceName = v.info.sourceName;
    }
    return result;
}

function icy(v: unknown): NodeLinkIcyMetadata | undefined {
    if (!obj(v) || !count(v.receivedAt) || !obj(v.icy) || !obj(v.metadata)) return;
    const { name, description, genre, url, bitrate } = v.icy;
    const { raw, streamTitle, streamUrl, fields } = v.metadata;
    if (!nullable(name) || !nullable(description) || !nullable(genre) || !nullable(url) || !nullable(bitrate) ||
        !text(raw, 16384) || !nullable(streamTitle) || !nullable(streamUrl) || !obj(fields)) return;
    const entries = Object.entries(fields);
    if (entries.length > 128) return;
    const clean: [string, string][] = [];
    for (const [key, value] of entries) {
        if (!text(key, 256) || !text(value)) return;
        clean.push([key, value]);
    }
    return { receivedAt: v.receivedAt, icy: { name, description, genre, url, bitrate },
        metadata: { raw, streamTitle, streamUrl, fields: Object.fromEntries(clean) } };
}
function strings<K extends string>(v: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string | null>> {
    const result: Partial<Record<K, string | null>> = {};
    for (const key of keys) { const item = v[key]; if (nullable(item)) result[key] = item; }
    return result;
}
function eternalBox(v: unknown): NodeLinkEternalBoxMetadata | undefined {
    if (!obj(v) || !text(v.id) || !v.id) return;
    const result: NodeLinkEternalBoxMetadata = { id: v.id };
    if (nullable(v.service)) result.service = v.service;
    if (v.analysisSummary === null) result.analysisSummary = null;
    else if (obj(v.analysisSummary)) {
        const summary: NonNullable<NodeLinkEternalBoxMetadata['analysisSummary']> = {};
        for (const key of ['durationMs', 'beats', 'bars', 'sections', 'tatums', 'segments'] as const) {
            const item = v.analysisSummary[key];
            if (item === null || count(item)) summary[key] = item;
        }
        result.analysisSummary = summary;
    }
    if (v.spotify === null) result.spotify = null;
    else if (obj(v.spotify)) {
        const spotify: NonNullable<NodeLinkEternalBoxMetadata['spotify']> = strings(v.spotify, ['id', 'url', 'isrc', 'artworkUrl', 'previewUrl'] as const);
        if (v.spotify.durationMs === null || count(v.spotify.durationMs)) spotify.durationMs = v.spotify.durationMs;
        result.spotify = spotify;
    }
    if (obj(v.links)) result.links = strings(v.links, ['jukeboxPage', 'analysisUrl', 'streamUrl', 'ogAudioSource', 'spotifyUrl'] as const);
    return result;
}

/** Does not fetch links, resolve tracks, alter the queue or infer a media clock from beats. */
export function readNodeLinkStreamEvent(value: unknown): NodeLinkStreamObservation | undefined {
    if (!obj(value) || value.op !== 'event' || typeof value.guildId !== 'string' || !/^\d{17,20}$/.test(value.guildId)) return;
    const track = trackReference(value.track);
    if (!track) return;
    const guildId = value.guildId;
    if (value.type === 'StreamMetadataEvent') {
        const stream = icy(value.stream);
        if (stream) return { guildId, track, kind: 'icy', stream };
    }
    if (value.type === 'EternalBoxInfoEvent') {
        const data = eternalBox(value.eternalbox);
        if (data) return { guildId, track, kind: 'eternalBoxInfo', eternalbox: data };
    }
    if (value.type === 'EternalBoxJumpEvent') {
        const data = value.eternalbox;
        if (obj(data) && text(data.id) && data.id && count(data.fromBeat) && count(data.toBeat) && (data.type === 'jump' || data.type === 'loop')) {
            return { guildId, track, kind: 'eternalBoxJump', eternalbox: { id: data.id, fromBeat: data.fromBeat, toBeat: data.toBeat, type: data.type } };
        }
    }
}
