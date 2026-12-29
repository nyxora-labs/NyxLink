import type { Node } from '../entities/Node';
import { NodeHealthMonitor } from './NodeHealthMonitor';
import { NodeState } from '../typings/types';

export interface NodeLoadTrendSnapshot {
    identifier: string;
    state: 'unknown' | 'observing' | 'healthy' | 'elevated' | 'degraded' | 'recovering';
    sampleCount: number;
    consecutiveElevated: number;
    consecutiveOverloaded: number;
    consecutiveHealthy: number;
    lastSampleAt?: number;
    source?: 'websocket' | 'rest';
    cpuPercent?: number;
    cpuMetric?: 'utilization' | 'load-average-per-core';
    memoryPercent?: number;
    /** Sustained overload with a currently overloaded measurement; advisory only. */
    rebalanceCandidate: boolean;
}

const minimumIntervalMs = 30000;
const confirmationSamples = 3;
const recoverySamples = 2;
const warningRatio = 0.85;

type Sample = {
    at: number;
    cpuPercent: number;
    cpuMetric: 'utilization' | 'load-average-per-core';
    memoryPercent: number;
    cpuThreshold: number;
    memoryThreshold: number;
    maxAge: number;
    elevated: boolean;
    overloaded: boolean;
};
type History = {
    backend: Node['backend'];
    socket: Node['socket'];
    session: Node['sessionId'];
    sample: Sample;
    source: 'websocket' | 'rest';
    count: number;
    elevated: number;
    overloaded: number;
    healthy: number;
    latched: boolean;
    state: NodeLoadTrendSnapshot['state'];
};
const history = new WeakMap<Node, History>();

function sampleOf(node: Node, now: number): Sample | undefined {
    const at = node.statsReceivedAt;
    const options = node.manager.options.node ?? {};
    const cpuThreshold = options.maxCpuLoad ?? 80;
    const memoryThreshold = options.maxMemoryUsage ?? 90;
    const maxAge = options.maxStatsAgeMs ?? 120000;
    if (node.manager.destroyed || node.manager.nodes.nodes.get(node.identifier) !== node ||
        !node.backend || node.state !== NodeState.READY ||
        typeof at !== 'number' || !Number.isFinite(at) || at > now || now - at > maxAge ||
        ![cpuThreshold, memoryThreshold, maxAge].every(n => Number.isFinite(n) && n > 0)) return undefined;
    const health = NodeHealthMonitor.inspect(node, options, now);
    if (health.cpuPercent === undefined || !Number.isFinite(health.cpuPercent) || !health.cpuMetric ||
        health.memoryPercent === undefined || !Number.isFinite(health.memoryPercent)) return undefined;
    return {
        at, cpuPercent: health.cpuPercent, cpuMetric: health.cpuMetric, memoryPercent: health.memoryPercent,
        cpuThreshold, memoryThreshold, maxAge,
        elevated: health.cpuPercent >= cpuThreshold * warningRatio || health.memoryPercent >= memoryThreshold * warningRatio,
        overloaded: health.state === 'unhealthy',
    };
}

function matches(node: Node, entry: History, sample: Sample): boolean {
    return node.backend === entry.backend && node.socket === entry.socket && node.sessionId === entry.session &&
        sample.cpuThreshold === entry.sample.cpuThreshold && sample.memoryThreshold === entry.sample.memoryThreshold &&
        sample.maxAge === entry.sample.maxAge;
}

function unknown(node: Node): NodeLoadTrendSnapshot {
    return { identifier: node.identifier, state: 'unknown', sampleCount: 0, consecutiveElevated: 0,
        consecutiveOverloaded: 0, consecutiveHealthy: 0, rebalanceCandidate: false };
}

/** Called only when the core admits a new REST or gateway stats observation.
 * Repeated fast probes, old sessions and stale data do not establish a trend.
 */
export function observeNodeLoad(node: Node, source: 'websocket' | 'rest', now = Date.now()): void {
    const sample = sampleOf(node, now);
    if (!sample) { history.delete(node); return; }
    let entry = history.get(node);
    if (entry && (!matches(node, entry, sample) || sample.at < entry.sample.at ||
        sample.at - entry.sample.at > sample.maxAge)) entry = undefined;
    if (entry && sample.at - entry.sample.at < minimumIntervalMs) return;
    if (!entry) entry = {
        backend: node.backend, socket: node.socket, session: node.sessionId, sample, source,
        count: 0, elevated: 0, overloaded: 0, healthy: 0, latched: false, state: 'observing',
    };
    entry.sample = sample;
    entry.source = source;
    entry.count = Math.min(10000, entry.count + 1);
    entry.elevated = sample.elevated ? Math.min(10000, entry.elevated + 1) : 0;
    entry.overloaded = sample.overloaded ? Math.min(10000, entry.overloaded + 1) : 0;
    entry.healthy = !sample.elevated ? Math.min(10000, entry.healthy + 1) : 0;
    if (entry.overloaded >= confirmationSamples) entry.latched = true;
    if (entry.healthy >= recoverySamples) entry.latched = false;
    if (entry.latched) entry.state = sample.overloaded ? 'degraded' : 'recovering';
    else if (entry.elevated >= confirmationSamples) entry.state = 'elevated';
    else if (entry.healthy >= recoverySamples) entry.state = 'healthy';
    else entry.state = 'observing';
    history.set(node, entry);
}

/** Credential-free detached evidence. A recommendation does not initiate migration. */
export function readNodeLoadTrend(node: Node, now = Date.now()): NodeLoadTrendSnapshot {
    const sample = sampleOf(node, now), entry = history.get(node);
    if (!sample || !entry || !matches(node, entry, sample) || entry.sample.at > now ||
        sample.at < entry.sample.at || now - entry.sample.at > sample.maxAge) return unknown(node);
    return {
        identifier: node.identifier, state: entry.state, sampleCount: entry.count,
        consecutiveElevated: entry.elevated, consecutiveOverloaded: entry.overloaded,
        consecutiveHealthy: entry.healthy, lastSampleAt: entry.sample.at, source: entry.source,
        cpuPercent: entry.sample.cpuPercent, cpuMetric: entry.sample.cpuMetric, memoryPercent: entry.sample.memoryPercent,
        rebalanceCandidate: entry.state === 'degraded' && sample.overloaded,
    };
}
