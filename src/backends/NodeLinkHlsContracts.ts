import { randomUUID } from 'node:crypto';
import { ProtocolResponseError } from './ProtocolValidation';

export interface NodeLinkHlsOptions {
    volume?: number;
    segmentDuration?: number;
    filters?: Record<string, unknown>;
    signal?: AbortSignal;
    timeoutMs?: number;
}
export interface NodeLinkHlsReadOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
}
/** Creating a server-side session via HEAD is an explicit mutating operation. */
export interface NodeLinkHlsHeadCreateOptions extends NodeLinkHlsOptions {
    allowSessionCreation: true;
}
/** HEAD resources. A segment probe can generate server-side media. */
export type NodeLinkHlsResource =
    | { kind: 'playlist' }
    | { kind: 'init' }
    | { kind: 'segment'; index: number; allowPreparation: true };

export interface NodeLinkHlsResourceInfo {
    kind: 'playlist' | 'init' | 'segment';
    contentType: 'application/vnd.apple.mpegurl' | 'video/mp4' | 'video/iso.segment';
    contentLength: number;
    statusCode: 200;
    segmentIndex?: number;
}

export interface NodeLinkHlsCreatedResourceInfo extends NodeLinkHlsResourceInfo {
    sessionId: string;
}

export function hlsHeadQuery(sessionId: string, resource: NodeLinkHlsResource): {
    operation: 'hls:playlist:head' | 'hls:init:head' | 'hls:segment:head';
    query: URLSearchParams;
    kind: NodeLinkHlsResource['kind'];
    index?: number;
} {
    if (!resource || typeof resource !== 'object' || Array.isArray(resource)) throw new TypeError('Invalid HLS HEAD resource');
    const kind = resource.kind;
    if (kind === 'playlist' || kind === 'init') {
        if (Object.keys(resource).some(key => key !== 'kind')) throw new TypeError('Invalid HLS HEAD resource options');
        return { operation: kind === 'playlist' ? 'hls:playlist:head' : 'hls:init:head', query: hlsReadQuery(sessionId), kind };
    }
    if (kind !== 'segment' || resource.allowPreparation !== true || resource.index === undefined ||
        Object.keys(resource).some(key => !['kind','index','allowPreparation'].includes(key))) throw new TypeError('HLS segment HEAD requires explicit preparation permission');
    const index = resource.index;
    return { operation: 'hls:segment:head', query: hlsReadQuery(sessionId, index), kind, index };
}

/** A fresh SDK-generated session; no automatic retry or implicit creation. */
export function hlsCreateHeadQuery(encodedTrack: string, resource: NodeLinkHlsResource, options: NodeLinkHlsHeadCreateOptions): ReturnType<typeof hlsHeadQuery> & { sessionId: string } {
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
        !Object.hasOwn(options, 'allowSessionCreation') || options.allowSessionCreation !== true ||
        Object.keys(options).some(key => !['allowSessionCreation','volume','segmentDuration','filters','signal','timeoutMs'].includes(key))) {
        throw new TypeError('HLS HEAD requires explicit session creation permission');
    }
    const { sessionId, query } = hlsCreateQuery(encodedTrack, options);
    const head = hlsHeadQuery(sessionId, resource);
    if (head.index !== undefined) query.set('segment', String(head.index));
    if (query.toString().length > 24000) throw new TypeError('HLS request exceeds URL limit');
    return { ...head, sessionId, query };
}

export function readHlsResourceInfo(headers: Record<string, unknown>, status: number, kind: NodeLinkHlsResource['kind'], index?: number): NodeLinkHlsResourceInfo {
    const fail = (field: string): never => { throw new ProtocolResponseError('NodeLink HLS HEAD', field); };
    const expected = kind === 'playlist' ? 'application/vnd.apple.mpegurl' : kind === 'init' ? 'video/mp4' : 'video/iso.segment';
    if (status !== 200 || typeof headers['content-type'] !== 'string' || headers['content-type'].split(';')[0].trim().toLowerCase() !== expected) return fail('status or content type');
    if (headers['content-range'] !== undefined || headers['content-encoding'] !== undefined && headers['content-encoding'] !== 'identity') return fail('unexpected representation framing');
    const raw = headers['content-length'];
    const limit = kind === 'playlist' ? 4 * 1024 * 1024 : 16 * 1024 * 1024;
    if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0 || Number(raw) > limit) return fail('content length');
    return { kind, contentType: expected, contentLength: Number(raw), statusCode: 200,
        ...(kind === 'segment' ? { segmentIndex: index } : {}) };
}

export interface NodeLinkHlsManifest {
    sessionId: string;
    playlist: string;
    /** Native playlist with ENDLIST, or an open/unknown-duration manifest. */
    complete?: boolean;
    /** Number of advertised media segments (not a guarantee of playback). */
    segmentCount?: number;
    /** Sum of advertised EXTINF durations, when the manifest is complete. */
    durationMs?: number;
}
export function hlsSessionId(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new TypeError('Invalid HLS session ID');
}
export function hlsTimeout(value?: number): number {
    const timeout = value ?? 30000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60000) throw new RangeError('Invalid HLS timeout');
    return timeout;
}
export function hlsCreateQuery(encodedTrack: string, options: NodeLinkHlsOptions): { sessionId: string; query: URLSearchParams } {
    if (typeof encodedTrack !== 'string' || !encodedTrack.trim() || encodedTrack.length > 16384 || /[\x00-\x20\x7f]/.test(encodedTrack)) throw new TypeError('Invalid HLS encoded track');
    const sessionId = randomUUID();
    const query = new URLSearchParams({ encodedTrack, sessionId });
    if (options.volume !== undefined) {
        if (!Number.isFinite(options.volume) || options.volume < 0 || options.volume > 1000) throw new TypeError('Invalid HLS volume');
        query.set('volume', String(options.volume));
    }
    if (options.segmentDuration !== undefined) {
        if (!Number.isFinite(options.segmentDuration) || options.segmentDuration < 1 || options.segmentDuration > 15) throw new TypeError('Invalid HLS segment duration');
        query.set('segmentDuration', String(options.segmentDuration));
    }
    if (options.filters !== undefined) {
        if (!options.filters || typeof options.filters !== 'object' || Array.isArray(options.filters)) throw new TypeError('Invalid HLS filters');
        const filters = JSON.stringify(options.filters);
        if (!filters || Buffer.byteLength(filters) > 4096) throw new TypeError('HLS filters too large');
        query.set('filters', filters);
    }
    if (query.toString().length > 24000) throw new TypeError('HLS request exceeds URL limit');
    return { sessionId, query };
}
export function hlsReadQuery(sessionId: string, index?: number): URLSearchParams {
    hlsSessionId(sessionId);
    const query = new URLSearchParams({ sessionId });
    if (index !== undefined) {
        if (!Number.isSafeInteger(index) || index < 0 || index > 1000000) throw new TypeError('Invalid HLS segment index');
        query.set('segment', String(index));
    }
    return query;
}
/** The SDK never follows manifest URLs. Validate the native relative URI
 * contract and pair every advertised segment with its EXTINF duration.
 * Unknown-duration native playlists may contain only the init map.
 */
export function validateHlsManifest(value: string, sessionId: string): NodeLinkHlsManifest {
    const lines = value.split(/\r?\n/).filter(Boolean);
    function fail(field: string): never { throw new ProtocolResponseError('NodeLink HLS', field); }
    if (lines[0] !== '#EXTM3U' || lines.length > 250000) fail('manifest');
    let map = false, complete = false, count = 0, durationMs = 0;
    let pendingDuration: number | undefined;
    let version: string | null | undefined;
    const validUri = (raw: string, file: string): URLSearchParams | undefined => {
        if (!raw.startsWith(file + '?') || /[\x00-\x20\x7f#]/.test(raw)) return;
        const query = new URLSearchParams(raw.slice(file.length + 1));
        if (query.getAll('sessionId').length !== 1 || query.get('sessionId') !== sessionId ||
            [...query.keys()].some(key=>!['sessionId','segment','_v'].includes(key)) ||
            query.getAll('_v').length > 1 ||
            (query.has('_v') && !/^\d{1,16}$/.test(query.get('_v')!))) return;
        const v = query.get('_v');
        if (version !== undefined && version !== v) return;
        if (file === 'init.mp4') return !query.has('segment') ? query : undefined;
        const seq = query.get('segment');
        return query.getAll('segment').length === 1 && seq !== null && /^\d{1,7}$/.test(seq) &&
            Number(seq) <= 1000000 ? query : undefined;
    };
    for (const line of lines.slice(1)) {
        if (complete) fail('data after ENDLIST');
        if (line.startsWith('#EXT-X-MAP:')) {
            const match = /^#EXT-X-MAP:URI="([^"]+)"$/.exec(line);
            const query = match ? validUri(match[1], 'init.mp4') : undefined;
            if (map || !query || pendingDuration !== undefined || count) fail('init URI');
            map = true;
            version = query.get('_v');
        } else if (line.startsWith('#EXTINF:')) {
            const match = /^#EXTINF:(\d+(?:\.\d+)?),$/.exec(line);
            const ms = match ? Math.round(Number(match[1]) * 1000) : NaN;
            if (!map || pendingDuration !== undefined || !Number.isSafeInteger(ms) || ms <= 0 || ms > 15000) fail('segment duration');
            pendingDuration = ms;
        } else if (line === '#EXT-X-ENDLIST') {
            if (!map || pendingDuration !== undefined || count === 0) fail('ENDLIST');
            complete = true;
        } else if (!line.startsWith('#')) {
            const query = validUri(line, 'segment.m4s');
            if (!map || !query || pendingDuration === undefined || Number(query.get('segment')) !== count) fail('segment URI or order');
            durationMs += pendingDuration;
            count++;
            pendingDuration = undefined;
        } else if (/URI\s*=/i.test(line)) {
            fail('unsupported URI tag');
        }
    }
    if (!map || pendingDuration !== undefined) fail('missing init URI or segment');
    return { sessionId, playlist: value, complete, segmentCount: count,
        ...(complete ? { durationMs } : {}) };
}

/** The released NodeLink FMP4 muxer emits ftyp/moov and styp/moof/mdat.
 * Validate bounded top-level box framing, not codec quality or audible content.
 */
export function validateHlsFragment(data: Buffer, kind: 'init' | 'segment'): void {
    const expected = kind === 'init' ? ['ftyp','moov'] : ['styp','moof','mdat'];
    let offset = 0;
    for (const type of expected) {
        if (data.length - offset < 8) throw new ProtocolResponseError('NodeLink HLS', 'truncated MP4 box');
        const size = data.readUInt32BE(offset);
        // Native FMP4Muxer uses ordinary 32-bit box sizes and nonempty data.
        if (size <= 8 || size > data.length - offset || data.toString('ascii',offset+4,offset+8) !== type) {
            throw new ProtocolResponseError('NodeLink HLS', 'invalid MP4 box framing');
        }
        offset += size;
    }
    if (offset !== data.length) throw new ProtocolResponseError('NodeLink HLS', 'unexpected MP4 box');
}
