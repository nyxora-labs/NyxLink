import { ProtocolResponseError } from './ProtocolValidation';
import { validateLoadStreamRange } from './ReleasedApiContracts';
import { validateNodeLinkStreamResponse } from './NodeLinkStreamResponse';

export interface NodeLinkDecodedStreamOptions {
    format?: 'raw' | 'pcm' | 'wav';
    position?: number;
    range?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
}

export interface NodeLinkDecodedStreamInfo {
    format: 'raw' | 'wav';
    statusCode: 200 | 206;
    acceptRanges: 'bytes' | 'none';
    contentLength?: number;
    contentRange?: { start: number; end: number; total: number };
}

/** HEAD explicitly selects decoded data. Passthrough/format discovery can resolve remote providers. */
export function decodedStreamQuery(encodedTrack: string, options: NodeLinkDecodedStreamOptions): { query: URLSearchParams; format: 'raw' | 'wav'; timeout: number } {
    if (typeof encodedTrack !== 'string' || !encodedTrack.trim() || /[\r\n]/.test(encodedTrack)) throw new TypeError('Invalid encoded track');
    if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['format','position','range','timeoutMs','signal'].includes(key))) throw new TypeError('Invalid decoded stream probe options');
    if (options.format !== undefined && !['raw','pcm','wav'].includes(options.format)) throw new TypeError('Only decoded raw or WAV HEAD is supported');
    if (options.position !== undefined && (!Number.isSafeInteger(options.position) || options.position < 0)) throw new TypeError('Invalid decoded stream position');
    const timeout = options.timeoutMs ?? 10000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30000) throw new RangeError('Invalid decoded stream timeout');
    validateLoadStreamRange(options.range, false);
    const format = options.format === 'wav' ? 'wav' : 'raw';
    const query = new URLSearchParams({ encodedTrack, format });
    if (options.position !== undefined) query.set('position', String(options.position));
    // HEAD requires a query rather than a body. Bound the encoded request target.
    if (query.toString().length > 8000) throw new RangeError('Decoded stream probe query exceeds limit');
    return { query, format, timeout };
}

export function readDecodedStreamInfo(headers: Record<string, unknown>, status: number, format: 'raw' | 'wav', requestedRange?: string): NodeLinkDecodedStreamInfo {
    const fail = (field: string): never => { throw new ProtocolResponseError('NodeLink decoded stream HEAD', field); };
    const integer = (value: unknown): number => {
        if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return fail('numeric header');
        return Number(value);
    };
    if (status !== 200 && status !== 206) return fail('status');
    validateNodeLinkStreamResponse(headers, format);
    if (headers['content-encoding'] !== undefined && headers['content-encoding'] !== 'identity') return fail('content encoding');
    const acceptRanges = headers['accept-ranges'];
    if (acceptRanges !== 'bytes' && acceptRanges !== 'none') return fail('Accept-Ranges');
    const contentLength = headers['content-length'] === undefined ? undefined : integer(headers['content-length']);
    const result: NodeLinkDecodedStreamInfo = { format, statusCode: status, acceptRanges, ...(contentLength !== undefined ? { contentLength } : {}) };
    if (status === 200) {
        if (headers['content-range'] !== undefined) return fail('unexpected Content-Range');
        if (acceptRanges === 'bytes' && requestedRange !== undefined && !/^bytes=0-$/i.test(requestedRange)) return fail('bounded range ignored');
        if (acceptRanges === 'bytes' && contentLength === undefined && !/^bytes=0-$/i.test(requestedRange ?? '')) return fail('missing finite length');
        return result;
    }
    if (!requestedRange || acceptRanges !== 'bytes') return fail('unsolicited partial response');
    const range = typeof headers['content-range'] === 'string' && /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers['content-range']);
    if (!range) return fail('Content-Range');
    const start = integer(range[1]), end = integer(range[2]), total = integer(range[3]);
    if (end < start || end >= total || contentLength !== end - start + 1) return fail('inconsistent range length');
    validateLoadStreamRange(requestedRange, false);
    const spec = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/i.exec(requestedRange)!;
    const expectedStart = spec[3] !== undefined ? Math.max(0, total - Number(spec[3])) : Number(spec[1]);
    const expectedEnd = spec[3] !== undefined || spec[2] === '' ? total - 1 : Math.min(total - 1, Number(spec[2]));
    if (start !== expectedStart || end !== expectedEnd || /^bytes=0-$/i.test(requestedRange)) return fail('range differs from requested representation');
    result.contentRange = { start, end, total };
    return result;
}
