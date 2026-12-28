import type { Node } from '../entities/Node';

/** Optional, manager-local concurrent transfer limit. This does not estimate
 * remote node capacity or limit already-restored players.
 */
export class RecoveryAdmission {
    private readonly pending = new WeakMap<Node, number>();
    private readonly listeners = new Set<() => void>();
    private revision = 0;

    constructor(private readonly limit?: number) {
        if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) {
            throw new TypeError('Recovery requires recoveryConcurrencyPerNode 1..100');
        }
    }

    public get version(): number { return this.revision; }

    public saturated(nodes: Iterable<Node>): string[] {
        if (this.limit === undefined) return [];
        return [...nodes].filter(node => (this.pending.get(node) ?? 0) >= this.limit!).map(node => node.identifier);
    }

    /** Synchronous reservation; no async gap between selection and admission. */
    public acquire(node: Node): (() => void) | undefined {
        if (this.limit === undefined) return () => {};
        const count = this.pending.get(node) ?? 0;
        if (count >= this.limit) return undefined;
        this.pending.set(node, count + 1);
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const remaining = (this.pending.get(node) ?? 1) - 1;
            if (remaining) this.pending.set(node, remaining);
            else this.pending.delete(node);
            this.revision++;
            // All waiters re-run eligibility; only one can reserve each free slot.
            for (const notify of [...this.listeners]) notify();
        };
    }

    /** No timer or polling. A superseding playback intent removes its waiter. */
    public waitForChange(observedVersion: number, signal: AbortSignal): Promise<void> {
        if (signal.aborted || observedVersion !== this.revision) return Promise.resolve();
        return new Promise(resolve => {
            const finish = () => {
                this.listeners.delete(finish);
                signal.removeEventListener('abort', finish);
                resolve();
            };
            this.listeners.add(finish);
            signal.addEventListener('abort', finish, { once: true });
            if (signal.aborted || observedVersion !== this.revision) finish();
        });
    }
}
