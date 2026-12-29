import { ProtocolResponseError } from './ProtocolValidation';
import { validateLoadStreamRange } from './ReleasedApiContracts';
import { validateNodeLinkStreamResponse } from './NodeLinkStreamResponse';

export type NodeLinkSourceStreamHeadOptions =
    | { format: 'formats'; allowSourceResolution: true; itag?: number; timeoutMs?: number; signal?: AbortSignal }
    | { format: 'passthrough'; allowSourceResolution: true; itag?: number; timeoutMs?: number; signal?: AbortSignal; position?: number; range?: string };

/** Only selected representation metadata. No provider URLs, raw headers or audio. */
export type NodeLinkSourceStreamHeadInfo =
    | { format: 'formats'; statusCode: 200; contentType: 'application/json'; contentLength: number }
    | { format: 'passthrough'; statusCode: 200 | 206; contentType: string;
        source: string; sourceFormat: string; protocol: string; advertisedSeekable: boolean;
        acceptRanges: 'bytes' | 'none'; rangeApplied: boolean; contentLength?: number;
        contentRange?: { start: number; end: number; total?: number } };

export function sourceStreamHeadQuery(encodedTrack: string, options: NodeLinkSourceStreamHeadOptions): {
    query: URLSearchParams; format: NodeLinkSourceStreamHeadOptions['format']; timeout: number; range?: string;
} {
    if (typeof encodedTrack !== 'string' || !encodedTrack.trim() || /[\x00-\x20\x7f]/.test(encodedTrack)) throw new TypeError('Invalid encoded track');
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
        !Object.hasOwn(options, 'allowSourceResolution') || options.allowSourceResolution !== true ||
        (options.format !== 'formats' && options.format !== 'passthrough')) throw new TypeError('Source HEAD requires explicit resolution permission and format');
    const allowed = ['allowSourceResolution','format','itag','timeoutMs','signal',...(options.format === 'passthrough' ? ['range','position'] : [])];
    if (Object.keys(options).some(key => !allowed.includes(key))) throw new TypeError('Invalid source HEAD options');
    if (options.itag !== undefined && (!Number.isSafeInteger(options.itag) || options.itag <= 0)) throw new TypeError('Invalid stream itag');
    const timeout = options.timeoutMs ?? 10000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30000) throw new RangeError('Invalid source stream timeout');
    const query = new URLSearchParams({ encodedTrack, format: options.format });
    if (options.itag !== undefined) query.set('itag', String(options.itag));
    const range = options.format === 'passthrough' ? options.range : undefined;
    validateLoadStreamRange(range, false);
    if (options.format === 'passthrough' && options.position !== undefined) {
        if (!Number.isSafeInteger(options.position) || options.position < 0) throw new TypeError('Invalid source stream position');
        query.set('position', String(options.position));
    }
    if (query.toString().length > 8000) throw new RangeError('Source stream probe query exceeds limit');
    return { query, format: options.format, timeout, range };
}

export function readSourceStreamHeadInfo(headers: Record<string, unknown>, status: number,
    format: NodeLinkSourceStreamHeadOptions['format'], range?: string): NodeLinkSourceStreamHeadInfo {
    const fail = (field: string): never => { throw new ProtocolResponseError('NodeLink source stream HEAD', field); };
    const integer = (value: unknown): number => {
        if (typeof value !== 'string' || !value.length || /[^0-9]/.test(value) || !Number.isSafeInteger(Number(value))) return fail('numeric header');
        return Number(value);
    };
    const type = headers['content-type'];
    const contentType = typeof type === 'string' && type.length <= 512 ? type.split(';',1)[0].trim().toLowerCase() : '';
    if (!/^[a-z0-9!#$&^_.+~-]+\/[a-z0-9!#$&^_.+~-]+$/.test(contentType)) return fail('content type');
    if (headers['content-encoding'] !== undefined && headers['content-encoding'] !== 'identity') return fail('content encoding');
    const contentLength = headers['content-length'] === undefined ? undefined : integer(headers['content-length']);
    if (format === 'formats') {
        if (status !== 200 || contentType !== 'application/json' || contentLength === undefined || contentLength <= 0 ||
            headers['content-range'] !== undefined || range !== undefined) return fail('formats representation');
        return { format, statusCode: 200, contentType: 'application/json', contentLength };
    }
    if (status !== 200 && status !== 206) return fail('status');
    validateNodeLinkStreamResponse(headers, 'passthrough');
    const token = (name: string): string => {
        const value = headers[name];
        if (typeof value !== 'string' || value.length > 128 || value.trim() !== value || !/^[A-Za-z0-9][A-Za-z0-9._+/-]*$/.test(value)) return fail(name);
        return value;
    };
    const seekable = headers['x-nodelink-seekable'], acceptRanges = headers['accept-ranges'];
    if ((seekable !== 'true' && seekable !== 'false') || (acceptRanges !== 'bytes' && acceptRanges !== 'none')) return fail('seek/range headers');
    const result: Extract<NodeLinkSourceStreamHeadInfo, {format:'passthrough'}> = {
        format, statusCode: status, contentType, source: token('x-nodelink-source'), sourceFormat: token('x-nodelink-format'),
        protocol: token('x-nodelink-protocol'), advertisedSeekable: seekable === 'true',
        acceptRanges, rangeApplied: status === 206, ...(contentLength !== undefined ? {contentLength} : {})
    };
    if (status === 200) {
        if (headers['content-range'] !== undefined) return fail('unexpected Content-Range');
        return result;
    }
    if (!range || acceptRanges !== 'bytes' || seekable !== 'true') return fail('unsolicited partial response');
    validateLoadStreamRange(range, false);
    const actual = typeof headers['content-range'] === 'string' && /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(headers['content-range']);
    if (!actual) return fail('Content-Range');
    const start = integer(actual[1]), end = integer(actual[2]), total = actual[3] === '*' ? undefined : integer(actual[3]);
    if (end < start || (total !== undefined && end >= total) || !Number.isSafeInteger(end-start+1) ||
        (contentLength !== undefined && contentLength !== end-start+1)) return fail('range framing');
    const spec = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/i.exec(range)!;
    if (spec[3] !== undefined) {
        if (total === undefined || start !== Math.max(0,total-Number(spec[3])) || end !== total-1) return fail('unverifiable suffix range');
    } else if (start !== Number(spec[1]) || (spec[2] !== '' && end > Number(spec[2])) ||
        (total !== undefined && end !== (spec[2] === '' ? total-1 : Math.min(total-1,Number(spec[2]))))) return fail('range differs from requested representation');
    result.contentRange = { start, end, ...(total !== undefined ? {total} : {}) };
    return result;
}
