import { performance } from 'node:perf_hooks';
import type { Manager } from '../core/Manager';
import type { Player } from '../entities/Player';
import type { Node } from '../entities/Node';
import type { INodeRebalanceReport, INodeRebalanceStats } from '../typings/Interfaces';

type Counters = Omit<INodeRebalanceStats, 'enabled'>;
const totals = new WeakMap<Manager, Counters>();
const empty = (): Counters => ({ attempts: 0, inFlight: 0, recovered: 0, failed: 0, cancelled: 0 });

/** Pure, detached and identifier-free diagnostic snapshot. */
export function readRebalanceStats(manager: Manager): INodeRebalanceStats {
    return { enabled: !manager.destroyed && manager.options.node?.autoRebalance === true, ...(totals.get(manager) ?? empty()) };
}

/** Begin only after admission; return an idempotent terminal recorder. */
export function beginRebalance(player: Player, source: Node, target: Node):
    (status: INodeRebalanceReport['status'], reason: INodeRebalanceReport['reason']) => void {
    const manager = player.manager;
    const entry = totals.get(manager) ?? empty();
    totals.set(manager, entry);
    entry.attempts++;
    entry.inFlight++;
    const start = performance.now();
    const identity = { source: source.identifier, target: target.identifier, backend: source.backend?.kind ?? 'unknown' as const };
    let completed = false;
    return (status, reason) => {
        if (completed) return;
        completed = true;
        const durationMs = Math.max(0, performance.now() - start);
        entry.inFlight--;
        entry[status]++;
        entry.lastDurationMs = durationMs;
        // A consumer may throw, remove a player, or mutate the detached report.
        // None of those actions can change the already-recorded outcome.
        try { manager.emit('playerNodeRebalance', player, { ...identity, status, reason, durationMs }); }
        catch { /* observational event */ }
    };
}
