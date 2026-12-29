import { ProtocolResponseError } from './ProtocolValidation';
import { profilerQuery, readNodeLinkProfilerSnapshot, readProfilerCommandResult, type NodeLinkProfilerOptions, type NodeLinkProfilerScope, type NodeLinkProfilerSnapshot, type NodeLinkProfilerCommandResult } from './NodeLinkDiagnostics';

export interface NodeLinkProfilerSequenceOptions extends NodeLinkProfilerOptions {
    action: 'all' | 'allocTop';
    scope: NodeLinkProfilerScope;
    confirm: true;
    allowResourceImpact: true;
    name?: string;
    durationMs?: number;
    samplingInterval?: number;
    /** Required for allocTop: upstream can stop an already-active sampling session. */
    allowExistingSamplingStop?: true;
}
export type NodeLinkProfilerSequenceResult =
    | { action: 'all'; scope: NodeLinkProfilerScope; startedAt: number; finishedAt: number;
        steps: { before: NodeLinkProfilerSnapshot; gc: NodeLinkProfilerCommandResult; afterGc: NodeLinkProfilerSnapshot; heapSnapshot: NodeLinkProfilerCommandResult } }
    | { action: 'allocTop'; scope: NodeLinkProfilerScope; startedAt: number; finishedAt: number; durationMs: number;
        steps: { started: NodeLinkProfilerCommandResult; stopped: NodeLinkProfilerCommandResult } };

interface SequenceBody {
    action: NodeLinkProfilerSequenceOptions['action'];
    scope: NodeLinkProfilerScope;
    name?: string;
    durationMs?: number;
    samplingInterval?: number;
}
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const fail = (field: string): never => { throw new ProtocolResponseError('NodeLink profiler sequence', field); };

export function profilerSequenceRequest(origin: string, options: NodeLinkProfilerSequenceOptions): {body: SequenceBody; timeout: number} {
    if (!options || typeof options !== 'object' || Array.isArray(options) || options.confirm !== true || options.allowResourceImpact !== true ||
        options.scope === undefined || (options.action !== 'all' && options.action !== 'allocTop') ||
        Object.keys(options).some(key => !['code','scope','allowLoopbackHttp','timeoutMs','signal','confirm','allowResourceImpact','action','name','durationMs','samplingInterval','allowExistingSamplingStop'].includes(key))) {
        throw new TypeError('Profiler sequence requires explicit scope, confirmation and resource-impact permission');
    }
    profilerQuery(origin,{code:options.code,scope:options.scope,allowLoopbackHttp:options.allowLoopbackHttp,signal:options.signal});
    const timeout = options.timeoutMs ?? 60000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 360000) throw new RangeError('Invalid profiler sequence timeout');
    const body: SequenceBody = {action:options.action,scope:options.scope};
    if (options.name !== undefined) {
        if (typeof options.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(options.name)) throw new TypeError('Invalid profiler label');
        body.name=options.name;
    }
    if (options.action === 'all') {
        if (options.durationMs !== undefined || options.samplingInterval !== undefined || options.allowExistingSamplingStop !== undefined) throw new TypeError('Allocation options are not valid for all');
    } else {
        if (options.allowExistingSamplingStop !== true) throw new TypeError('Allocation sequence requires explicit existing-sampling-stop permission');
        const duration=options.durationMs ?? 10000;
        if (!Number.isSafeInteger(duration) || duration < 1000 || duration > 120000 || timeout <= duration) throw new RangeError('Invalid allocation sequence duration or timeout');
        body.durationMs=duration;
        if (options.samplingInterval !== undefined) {
            if (!Number.isSafeInteger(options.samplingInterval) || options.samplingInterval < 4096 || options.samplingInterval > 1048576) throw new TypeError('Invalid allocation sampling interval');
            body.samplingInterval=options.samplingInterval;
        }
    }
    return {body,timeout};
}

/** Project each step; do not return callsites, artifact paths, unknown metadata or raw errors. */
export function readProfilerSequenceResult(value: unknown, expected: SequenceBody): NodeLinkProfilerSequenceResult {
    if (!record(value) || value.action !== expected.action || value.scope !== expected.scope ||
        !integer(value.startedAt) || !integer(value.finishedAt) || !record(value.steps)) return fail('sequence envelope');
    const scope=expected.scope, startedAt=value.startedAt, finishedAt=value.finishedAt;
    if (expected.action === 'all') {
        const before=readNodeLinkProfilerSnapshot(value.steps.before,scope);
        const gc=readProfilerCommandResult(value.steps.gc,'forceGc',scope);
        const afterGc=readNodeLinkProfilerSnapshot(value.steps.afterGc,scope);
        const heapSnapshot=readProfilerCommandResult(value.steps.heapSnapshot,'heapSnapshot',scope);
        // The upstream timestamps each step before executing it, and finishes the sequence afterward.
        if (startedAt !== before.timestamp || gc.timestamp < before.timestamp || afterGc.timestamp < gc.timestamp ||
            heapSnapshot.timestamp < afterGc.timestamp || finishedAt < heapSnapshot.timestamp) return fail('sequence timestamps');
        return {action:'all',scope,startedAt,finishedAt,steps:{before,gc,afterGc,heapSnapshot}};
    }
    if (!integer(value.durationMs) || value.durationMs !== expected.durationMs) return fail('allocation duration');
    const started=readProfilerCommandResult(value.steps.started,'heapSamplingStart',scope);
    const stopped=readProfilerCommandResult(value.steps.stopped,'heapSamplingStop',scope);
    if (startedAt !== started.timestamp || stopped.timestamp < started.timestamp || finishedAt < stopped.timestamp) return fail('sequence timestamps');
    return {action:'allocTop',scope,startedAt,finishedAt,durationMs:value.durationMs,steps:{started,stopped}};
}
