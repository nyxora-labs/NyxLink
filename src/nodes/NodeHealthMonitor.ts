import type { Node } from '../entities/Node';
import type { INodeOptions } from '../typings/Interfaces';
import { NodeState } from '../typings/types';
import { systemLoadPressure, usesLoadAverage } from './NodeLoadMetrics';

export type NodeHealth = {
    state: 'healthy' | 'unhealthy' | 'unknown' | 'unavailable' | 'draining';
    reason: string;
    /** For NodeLink, load average per logical core × 100, not utilization. */
    cpuPercent?: number;
    cpuMetric?: 'utilization' | 'load-average-per-core';
    memoryPercent?: number;
};

/** Observes existing statistics; it adds no polling timer or automatic migration. */
export class NodeHealthMonitor {
    public static available(node: Node): boolean {
        return node.connected && !node.destroyed &&
            node.state !== NodeState.DISCONNECTED && node.state !== NodeState.DESTROYED &&
            node.state !== NodeState.CONNECTING;
    }

    public static inspect(node: Node, options: INodeOptions = {}, now = Date.now()): NodeHealth {
        if (!this.available(node)) return { state: 'unavailable', reason: 'Node is not connected' };
        if (node.draining) return { state: 'draining', reason: 'Node is draining' };
        if (node.circuit && node.circuit.state !== 'closed') return { state: 'unhealthy', reason: 'Node circuit is open' };
        const stats = node.stats;
        if (!stats) return { state: 'unknown', reason: 'No statistics received' };
        if (node.statsReceivedAt !== undefined && (!Number.isFinite(node.statsReceivedAt) || node.statsReceivedAt > now || now - node.statsReceivedAt > (options.maxStatsAgeMs ?? 120000))) {
            return { state: 'unknown', reason: 'Statistics are stale' };
        }
        const cpu = systemLoadPressure(node);
        const used = stats.memory?.used;
        const allocated = stats.memory?.allocated;
        if (cpu === undefined || ![cpu, used, allocated].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) || !allocated) {
            return { state: 'unknown', reason: 'Statistics are incomplete or invalid' };
        }
        const cpuPercent = cpu * 100;
        const memoryPercent = used / allocated * 100;
        const overloaded = cpuPercent >= (options.maxCpuLoad ?? 80) || memoryPercent >= (options.maxMemoryUsage ?? 90);
        return { state: overloaded ? 'unhealthy' : 'healthy', reason: overloaded ? 'Load threshold exceeded' : 'Load within thresholds', cpuPercent, cpuMetric: usesLoadAverage(node) ? 'load-average-per-core' : 'utilization', memoryPercent };
    }
}
