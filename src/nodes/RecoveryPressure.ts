import type { Node } from '../entities/Node';

const maxRecentAgeMs = 120000;
type Pressure = {
    backend: Node['backend'];
    socket: Node['socket'];
    session: Node['sessionId'];
    sample: Node['stats'];
    receivedAt: Node['statsReceivedAt'];
    pending: number;
    recent: number;
    expiresAt: number;
};

// A local scheduling hint, not a measurement of server player count.
// No timers, player references, remote requests or globally retained nodes.
const pressure = new WeakMap<Node, Pressure>();

function active(node: Node, now: number): Pressure | undefined {
    const entry = pressure.get(node);
    if (!entry) return undefined;
    if (node.destroyed || node.manager.destroyed || node.backend !== entry.backend ||
        node.socket !== entry.socket || node.sessionId !== entry.session ||
        node.manager.nodes.nodes.get(node.identifier) !== node) {
        pressure.delete(node);
        return undefined;
    }
    if (node.stats !== entry.sample || node.statsReceivedAt !== entry.receivedAt) {
        entry.sample = node.stats;
        entry.receivedAt = node.statsReceivedAt;
        entry.recent = 0;
        entry.expiresAt = 0;
    } else if (now >= entry.expiresAt) {
        entry.recent = 0;
    }
    return entry;
}

/** Current in-flight reservations plus recent successful arrivals since the last sample. */
export function recoveryPressure(node: Node, now = Date.now()): number {
    const entry = active(node, now);
    return entry ? entry.pending + entry.recent : 0;
}

/** Reserve synchronously before transfer. Release exactly once on every outcome. */
export function reserveRecovery(node: Node): (arrived: boolean) => void {
    const now = Date.now();
    let entry = active(node, now);
    if (!entry) {
        entry = {
            backend: node.backend, socket: node.socket, session: node.sessionId,
            sample: node.stats, receivedAt: node.statsReceivedAt,
            pending: 0, recent: 0, expiresAt: 0,
        };
        pressure.set(node, entry);
    }
    entry.pending++;
    const reservation = entry;
    let released = false;
    return arrived => {
        if (released) return;
        released = true;
        reservation.pending--;
        const settledAt = Date.now();
        if (!arrived || active(node, settledAt) !== reservation) return;
        // The latest aggregate may already include this arrival. Prefer a
        // conservative, temporary estimate until the next stats snapshot.
        reservation.recent++;
        reservation.expiresAt = settledAt + maxRecentAgeMs;
    };
}
