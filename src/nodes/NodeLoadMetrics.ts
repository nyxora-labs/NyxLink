import type { Node } from '../entities/Node';

/**
 * Lavalink reports measured CPU utilization, NodeLink reports the one-minute
 * system load average. Divide the latter by logical cores for scheduling
 * pressure, without altering the native statistics or labeling it utilization.
 */
export function systemLoadPressure(node: Node): number | undefined {
    const cpu = node.stats?.cpu;
    const value = cpu?.systemLoad;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
    if (!usesLoadAverage(node)) return value;
    const cores = cpu?.cores;
    if (typeof cores !== 'number' || !Number.isSafeInteger(cores) || cores <= 0) return undefined;
    return value / cores;
}

export function usesLoadAverage(node: Node): boolean {
    return node.backend?.kind === 'nodelink' || (!node.backend && node.isNodeLink === true);
}
