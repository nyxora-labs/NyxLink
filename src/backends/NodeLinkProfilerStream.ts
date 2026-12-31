import { ProtocolResponseError } from './ProtocolValidation';
import { diagnosticsTimeout, profilerQuery, readNodeLinkProfilerSnapshot, type NodeLinkProfilerOptions, type NodeLinkProfilerScope, type NodeLinkProfilerSnapshot } from './NodeLinkDiagnostics';

export interface NodeLinkProfilerStreamOptions extends NodeLinkProfilerOptions {
    allowStreaming: true;
    intervalMs?: number;
    sampleCount?: number;
}
export interface NodeLinkProfilerWarning {
    level: 'warn';
    type: 'heap_pressure' | 'heap_growth_spike' | 'rss_growth_spike' | 'old_space_growth_suspect';
    pid: number | null;
    kind: 'master' | 'worker' | 'sourceWorker';
}
export interface NodeLinkProfilerStreamSample {
    timestamp: number;
    snapshot: NodeLinkProfilerSnapshot;
    warnings: NodeLinkProfilerWarning[];
}

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const fail = (field: string): never => { throw new ProtocolResponseError('NodeLink profiler SSE', field); };
const warningTypes = ['heap_pressure','heap_growth_spike','rss_growth_spike','old_space_growth_suspect'] as const;
const processKinds = ['master','worker','sourceWorker'] as const;
const FRAME_LIMIT = 1024 * 1024;
const TOTAL_LIMIT = 4 * 1024 * 1024;

export function profilerStreamQuery(origin: string, options: NodeLinkProfilerStreamOptions): { query: URLSearchParams; sampleCount: number; timeout: number } {
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
        !Object.hasOwn(options,'allowStreaming') || options.allowStreaming !== true ||
        Object.keys(options).some(key => !['allowStreaming','code','scope','allowLoopbackHttp','timeoutMs','signal','intervalMs','sampleCount'].includes(key))) throw new TypeError('Profiler streaming requires explicit permission and bounded options');
    const query = profilerQuery(origin, options);
    const interval = options.intervalMs ?? 2000, count = options.sampleCount ?? 3;
    const timeout = diagnosticsTimeout(options.timeoutMs);
    if (!Number.isSafeInteger(interval) || interval < 700 || interval > 15000 ||
        !Number.isSafeInteger(count) || count < 2 || count > 10 || timeout <= (count-1)*interval) throw new RangeError('Invalid profiler stream collection budget');
    query.set('stream','true');
    query.set('intervalMs',String(interval));
    query.set('allocEveryMs','0');
    return {query,sampleCount:count,timeout};
}

export function readProfilerStreamSample(value: unknown, scope: NodeLinkProfilerScope): NodeLinkProfilerStreamSample {
    if (!record(value) || !integer(value.timestamp) || !Array.isArray(value.warnings) ||
        value.warnings.length > 4096 || value.allocTop != null) return fail('snapshot envelope');
    const snapshot = readNodeLinkProfilerSnapshot(value.snapshot, scope);
    const warnings: NodeLinkProfilerWarning[] = value.warnings.map(row => {
        if (!record(row) || row.level !== 'warn' || (row.pid !== null && !integer(row.pid)) ||
            !warningTypes.includes(row.type as NodeLinkProfilerWarning['type']) ||
            !processKinds.includes(row.kind as NodeLinkProfilerWarning['kind'])) return fail('warning');
        return {level:'warn',type:row.type as NodeLinkProfilerWarning['type'],pid:row.pid,kind:row.kind as NodeLinkProfilerWarning['kind']};
    });
    return {timestamp:value.timestamp,snapshot,warnings};
}

/** Bounded native SSE collection: comments and split UTF-8/CRLF frames are supported. */
export async function collectProfilerStream(stream: AsyncIterable<Uint8Array>, scope: NodeLinkProfilerScope,
    count: number, signal: AbortSignal, current: () => boolean): Promise<NodeLinkProfilerStreamSample[]> {
    if (!Number.isSafeInteger(count) || count < 2 || count > 10) throw new RangeError('Invalid profiler sample count');
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let buffer = '', bytes = 0;
    const results: NodeLinkProfilerStreamSample[] = [];
    const check = () => { signal.throwIfAborted(); if (!current()) throw new Error('NodeLink profiler stream context changed'); };
    for await (const chunk of stream) {
        check();
        bytes += chunk.byteLength;
        if (bytes > TOTAL_LIMIT) return fail('byte limit');
        try { buffer += decoder.decode(chunk,{stream:true}); } catch { return fail('UTF-8'); }
        for (;;) {
            const boundary = /\r?\n\r?\n/.exec(buffer);
            if (!boundary) break;
            const frame = buffer.slice(0,boundary.index);
            buffer = buffer.slice(boundary.index+boundary[0].length);
            if (Buffer.byteLength(frame)>FRAME_LIMIT) return fail('frame limit');
            let event: string | undefined;
            const data: string[] = [];
            for (const line of frame.split(/\r?\n/)) {
                if (!line || line.startsWith(':')) continue;
                const colon=line.indexOf(':');
                const field=colon<0?line:line.slice(0,colon);
                const value=colon<0?'':line.slice(colon+1).replace(/^ /,'');
                if (field==='event' && event===undefined) event=value;
                else if (field==='data') data.push(value);
                else return fail('unexpected SSE field');
            }
            if (event===undefined && data.length===0) continue;
            if (event!=='snapshot' || data.length===0) return fail('unexpected SSE event');
            let parsed: unknown;
            try { parsed=JSON.parse(data.join('\n')); } catch { return fail('invalid SSE JSON'); }
            check();
            results.push(readProfilerStreamSample(parsed,scope));
            if (results.length === count) return results;
        }
        if (Buffer.byteLength(buffer)>FRAME_LIMIT) return fail('frame limit');
    }
    check();
    return fail('stream ended before requested samples');
}
