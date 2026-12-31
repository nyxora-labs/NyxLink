import { ProtocolResponseError } from './ProtocolValidation';

export type LyricsRequestOptions = { lang?: string; source?: string; type?: 'lyrics' | 'onlyCaptions' };
export type SourceHealthStatus = 'unknown' | 'idle' | 'healthy' | 'degraded' | 'unavailable' | 'rate_limited' | 'restricted' | 'misconfigured';
export interface SourceHealthEntry {
    status: SourceHealthStatus;
    reason?: string | null;
    message?: string;
    recommendedAction?: string | null;
    latency?: { p50: number; p95: number; jitter: number; average?: number };
    successRate?: number;
    circuitBreaker?: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    totalRequests?: number;
    consecutiveFailures?: number;
    lastActivityAt?: number | null;
    lastSuccessAt?: number | null;
    lastFailureAt?: number | null;
}
export interface SourceHealthResponse {
    enabled: boolean;
    timestamp: number;
    summary: Record<SourceHealthStatus | 'total', number>;
    sources: Record<string, SourceHealthEntry>;
    probe: {
        enabled: boolean;
        intervalMs: number;
        nextRunAt: number | null;
        lastRunAt: number | null;
        running: boolean;
        currentSources: Array<{ source: string; startedAt: number }>;
        nextSources: string[];
        eligibleSources: number;
    };
}

const statuses = ['unknown','idle','healthy','degraded','unavailable','rate_limited','restricted','misconfigured'] as const;
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const count = (v: unknown): boolean => number(v) && Number.isSafeInteger(v);
const timestamp = (v: unknown): boolean => v === null || number(v);
const optional = (v: unknown, check: (v: unknown) => boolean): boolean => v === undefined || check(v);

/** Validate the public wire contract independently of NodeLink's server implementation. */
export function validateSourceHealth(value: unknown): asserts value is SourceHealthResponse {
    const invalid = (field: string): never => { throw new ProtocolResponseError('source health', field); };
    if (!obj(value) || typeof value.enabled !== 'boolean' || !number(value.timestamp) ||
        !obj(value.summary) || !obj(value.sources) || !obj(value.probe)) throw new ProtocolResponseError('source health', 'envelope');
    const summary = value.summary;
    for (const key of ['total', ...statuses]) if (!count(summary[key])) invalid('summary counters');
    const actual = new Map<SourceHealthStatus, number>(statuses.map(status => [status, 0]));
    const sources = Object.entries(value.sources);
    for (const [source, entry] of sources) {
        if (!/^[\w.-]+$/.test(source) || !obj(entry)) throw new ProtocolResponseError('source health', 'source entry');
        validateSourceHealthEntry(entry);
        actual.set(entry.status, (actual.get(entry.status) ?? 0) + 1);
    }
    // The native endpoint provides both representations in the same synchronous snapshot.
    if (summary.total !== sources.length || statuses.some(status => summary[status] !== actual.get(status))) invalid('summary consistency');
    const p = value.probe;
    if (typeof p.enabled !== 'boolean' || typeof p.running !== 'boolean' || !number(p.intervalMs) ||
        !timestamp(p.nextRunAt) || !timestamp(p.lastRunAt) || !count(p.eligibleSources) ||
        !Array.isArray(p.nextSources) || !p.nextSources.every(v => typeof v === 'string') ||
        !Array.isArray(p.currentSources) || !p.currentSources.every(v => obj(v) && typeof v.source === 'string' && number(v.startedAt))) invalid('probe');
}

export function lyricsParameters(encodedTrack: string, options?: string | LyricsRequestOptions): URLSearchParams {
    if (typeof encodedTrack !== 'string' || !encodedTrack.trim() || encodedTrack.length > 65536 || /[\x00-\x1f\x7f]/.test(encodedTrack)) throw new TypeError('Lyrics require an encoded track');
    const params = new URLSearchParams({ encodedTrack });
    const request = typeof options === 'string' ? { lang: options } : options ?? {};
    if (!obj(request)) throw new TypeError('Invalid lyrics options');
    for (const key of ['lang','source'] as const) {
        const value = request[key];
        if (value !== undefined) {
            if (typeof value !== 'string' || value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) throw new TypeError('Invalid lyrics option: ' + key);
            if (value.trim()) params.set(key, value.trim());
        }
    }
    const type: unknown = request.type;
    if (type !== undefined) {
        if (type !== 'lyrics' && type !== 'onlyCaptions' && type !== 'captions') throw new TypeError('Invalid lyrics request type');
        params.set('type', type === 'captions' ? 'onlyCaptions' : type);
    }
    return params;
}

/** Native lyrics may be synced, unsynced, captions, raw Lyricsfile, empty, or a provider error.
 * Keep provider extension fields intact; validate their known envelope and line fields.
 */
export function validateNodeLinkLyrics(value: unknown): void {
    const invalid = (field: string): never => { throw new ProtocolResponseError('NodeLink lyrics', field); };
    if (!obj(value) || !obj(value.data)) throw new ProtocolResponseError('NodeLink lyrics', 'envelope');
    const data = value.data;
    if (value.loadType === 'empty') {
        if (Object.keys(data).length !== 0) invalid('empty result');
        return;
    }
    if (value.loadType === 'error') {
        if (typeof data.message !== 'string' || !optional(data.severity, v => typeof v === 'string')) invalid('provider error');
        return;
    }
    if (value.loadType !== 'lyrics') invalid('loadType');
    if (!optional(data.synced, v => typeof v === 'boolean') ||
        !optional(data.kind, v => v === 'lyrics' || v === 'captions') ||
        !optional(data.lyricsfile, v => typeof v === 'string') ||
        !['introEndMs','outroStartMs'].every(k => optional(data[k], number))) invalid('metadata');
    if (data.lines !== undefined) {
        if (!Array.isArray(data.lines) || data.lines.length > 50000) throw new ProtocolResponseError('NodeLink lyrics', 'lines');
        const time = (v: unknown) => v === null || v === -1 || number(v);
        for (const line of data.lines) {
            if (!obj(line) || typeof line.text !== 'string' ||
                !optional(line.time, time) || !optional(line.duration, time) ||
                !optional(line.kind, v => v === 'lyric' || v === 'instrumental') ||
                !optional(line.words, v => Array.isArray(v) && v.every(obj)) ||
                !optional(line.alternatives, v => Array.isArray(v) && v.every(alt =>
                    obj(alt) && (alt.kind === 'translation' || alt.kind === 'romanization') &&
                    typeof alt.text === 'string' && optional(alt.language, lang => typeof lang === 'string')))) invalid('line');
        }
    }
}

export interface SourceHealthSnapshotEvent {
    op: 'event';
    type: 'SourceHealthSnapshotEvent';
    sources: Record<string, SourceHealthEntry>;
    timestamp?: number;
}
export interface SourceHealthChangeEvent extends SourceHealthEntry {
    op: 'event';
    type: 'SourceHealthChangeEvent';
    source: string;
    previousStatus: SourceHealthStatus;
    timestamp: number;
}
export type SourceHealthEvent = SourceHealthSnapshotEvent | SourceHealthChangeEvent;

export function validateSourceHealthEntry(entry: unknown): asserts entry is SourceHealthEntry {
    if (!obj(entry)) throw new ProtocolResponseError('source health', 'source entry');
    if (!statuses.some(status => status === entry.status) ||
            !optional(entry.successRate, v => number(v) && v <= 100) ||
            !optional(entry.circuitBreaker, v => ['CLOSED','OPEN','HALF_OPEN'].some(state => state === v)) ||
            !optional(entry.latency, v => obj(v) && number(v.p50) && number(v.p95) && number(v.jitter) && optional(v.average, number)) ||
            !optional(entry.totalRequests, count) || !optional(entry.consecutiveFailures, count) ||
            !optional(entry.lastActivityAt, timestamp) || !optional(entry.lastSuccessAt, timestamp) ||
            !optional(entry.lastFailureAt, timestamp) ||
            !optional(entry.message, v => typeof v === 'string') ||
            !optional(entry.reason, v => v === null || typeof v === 'string') ||
            !optional(entry.recommendedAction, v => v === null || typeof v === 'string')) throw new ProtocolResponseError('source health', 'source telemetry');
}
export function validateSourceHealthEvent(value: unknown): asserts value is SourceHealthEvent {
    if (!obj(value) || value.op !== 'event') throw new ProtocolResponseError('source health event', 'envelope');
    if (value.type === 'SourceHealthSnapshotEvent') {
        if (!obj(value.sources) || !optional(value.timestamp, number)) throw new ProtocolResponseError('source health event', 'snapshot');
        for (const [source, entry] of Object.entries(value.sources)) {
            if (!/^[\w.-]+$/.test(source)) throw new ProtocolResponseError('source health event', 'source name');
            validateSourceHealthEntry(entry);
        }
    } else if (value.type === 'SourceHealthChangeEvent') {
        if (typeof value.source !== 'string' || !/^[\w.-]+$/.test(value.source) ||
            !statuses.some(status => status === value.previousStatus) || !number(value.timestamp)) {
            throw new ProtocolResponseError('source health event', 'change');
        }
        validateSourceHealthEntry(value);
    } else throw new ProtocolResponseError('source health event', 'type');
}

/** NodeLink per-player transition options. Durations are milliseconds. */
export interface CrossfadeOptions {
    enabled: boolean;
    duration?: number;
    curve?: 'linear' | 'sine' | 'sinusoidal';
    mode?: 'stream' | 'smart' | 'preload';
    minBufferMs?: number;
    bufferMs?: number;
}

/** Reject invalid controls rather than silently relying on server coercion. */
export function normalizeCrossfade(value: unknown): CrossfadeOptions {
    if (!obj(value) || typeof value.enabled !== 'boolean') throw new TypeError('Crossfade requires an enabled boolean');
    const result: CrossfadeOptions = { enabled: value.enabled };
    for (const key of ['duration','minBufferMs','bufferMs'] as const) {
        const v = value[key];
        if (v === undefined) continue;
        if (!number(v) || !Number.isSafeInteger(v) || v > 30000 || key === 'minBufferMs' && v < 20) throw new TypeError('Invalid crossfade ' + key);
        result[key] = v;
    }
    if (value.curve !== undefined) {
        if (value.curve !== 'linear' && value.curve !== 'sine' && value.curve !== 'sinusoidal') throw new TypeError('Invalid crossfade curve');
        result.curve = value.curve;
    }
    if (value.mode !== undefined) {
        if (value.mode !== 'stream' && value.mode !== 'smart' && value.mode !== 'preload') throw new TypeError('Invalid crossfade mode');
        result.mode = value.mode;
    }
    return result;
}

/** Opt-in queue preparation, with a lead window measured in milliseconds. */
export interface QueuePreloadOptions { enabled: boolean; leadMs?: number }

/** Canonical durable preference; never retain an encoded reservation or caller metadata. */
export function normalizeQueuePreload(value: unknown): Required<QueuePreloadOptions> {
    if (!obj(value) || typeof value.enabled !== 'boolean' ||
        value.leadMs !== undefined && (typeof value.leadMs !== 'number' || !Number.isSafeInteger(value.leadMs) ||
            value.leadMs < 1000 || value.leadMs > 120000)) throw new TypeError('Invalid queue preload options');
    return { enabled: value.enabled, leadMs: value.leadMs === undefined ? 35000 : value.leadMs };
}


/** NodeLink's 2026-11-22 /v4/loadstream format=formats payload. */
export interface NodeLinkStreamFormat {
    itag: number | null;
    type: 'audio' | 'video' | 'muxed' | null;
    format: string | null;
    codec: string | null;
    mimeType: string | null;
    bitrate: number | null;
    quality: string | null;
    width: number | null;
    height: number | null;
    fps: number | null;
    contentLength: number | null;
}
export interface NodeLinkStreamFormats {
    source: string;
    protocol: string;
    format: string | null;
    mimeType: string;
    itag: number | null;
    seekable: boolean;
    byteRangeSupported: boolean;
    formats: NodeLinkStreamFormat[];
}

/** Keep malformed JSON metadata out of downstream stream-selection logic. */
export function validateNodeLinkStreamFormats(value: unknown): asserts value is NodeLinkStreamFormats {
    const invalid = (part: string): never => { throw new ProtocolResponseError('NodeLink stream formats', part); };
    const nullableString = (v: unknown): boolean => v === null || typeof v === 'string';
    const nullableCount = (v: unknown): boolean => v === null || number(v);
    const nullableItag = (v: unknown): boolean => v === null || (count(v) && (v as number) > 0);
    if (!obj(value)) invalid('envelope');
    const catalogue = value as Record<string, unknown>;
    if (typeof catalogue.source !== 'string' || typeof catalogue.protocol !== 'string' ||
        !nullableString(catalogue.format) || typeof catalogue.mimeType !== 'string' || !nullableItag(catalogue.itag) ||
        typeof catalogue.seekable !== 'boolean' || typeof catalogue.byteRangeSupported !== 'boolean' ||
        !Array.isArray(catalogue.formats) || catalogue.formats.length > 256) invalid('envelope');
    const formats = catalogue.formats as unknown[];
    for (const format of formats) {
        if (!obj(format) || !nullableItag(format.itag) ||
            ![null, 'audio', 'video', 'muxed'].includes(format.type as any) ||
            !nullableString(format.format) || !nullableString(format.codec) ||
            !nullableString(format.mimeType) || !nullableString(format.quality) ||
            !nullableCount(format.bitrate) || !nullableCount(format.width) ||
            !nullableCount(format.height) || !nullableCount(format.fps) ||
            !nullableCount(format.contentLength)) invalid('format entry');
    }
}
