/** Admission is bounded per manager; individual players still share their pending recovery. */
export class RecoveryQueue<T> {
    private active = 0;
    // A Set preserves FIFO order while allowing direct removal of aborted waiters.
    private readonly waiting = new Set<() => void>();

    constructor(private readonly concurrency = 4, private readonly maxWaiting = 1000) {
        if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100 ||
            !Number.isInteger(maxWaiting) || maxWaiting < 0 || maxWaiting > 10000) {
            throw new TypeError('Recovery requires concurrency 1..100 and queue limit 0..10000');
        }
    }

    /** Opportunistic maintenance must never join or jump the recovery backlog. */
    public tryRun(operation: () => Promise<T>): Promise<T> | undefined {
        if (this.active >= this.concurrency || this.waiting.size) return undefined;
        return this.run(operation, () => { throw new Error('Unexpected recovery admission overflow'); });
    }

    /** Cancellation is only for waiting work. Once admitted, the operation owns its lifecycle. */
    public run(operation: () => Promise<T>, overflow: () => T, cancellation?: { signal: AbortSignal; onCancel: () => T }): Promise<T> {
        return new Promise((resolve, reject) => {
            const cancel = () => {
                if (!cancellation || !this.waiting.delete(start)) return;
                cancellation.signal.removeEventListener('abort', cancel);
                try { resolve(cancellation.onCancel()); }
                catch (error) { reject(error); }
            };
            const start = () => {
                this.waiting.delete(start);
                cancellation?.signal.removeEventListener('abort', cancel);
                this.active++;
                void Promise.resolve().then(operation).then(resolve, reject).finally(() => {
                    this.active--;
                    this.waiting.values().next().value?.();
                });
            };
            if (cancellation?.signal.aborted) resolve(cancellation.onCancel());
            else if (this.active < this.concurrency) start();
            else if (this.waiting.size >= this.maxWaiting) resolve(overflow());
            else {
                this.waiting.add(start);
                cancellation?.signal.addEventListener('abort', cancel, { once: true });
                if (cancellation?.signal.aborted) cancel();
            }
        });
    }
}
