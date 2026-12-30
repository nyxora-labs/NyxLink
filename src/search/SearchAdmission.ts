export type BackendSearchStats = { enabled: false } | {
    enabled: true;
    closed: boolean;
    concurrency: number;
    queueLimit: number;
    active: number;
    queued: number;
    peakActive: number;
    peakQueued: number;
    admitted: number;
    settled: number;
    rejectedFull: number;
    cancelledQueued: number;
};

/** Manager-local FIFO for backend search dispatch only. Active work owns its slot until settlement. */
export class SearchAdmission {
    private active = 0;
    private closed = false;
    private peakActive = 0;
    private peakQueued = 0;
    private admitted = 0;
    private settled = 0;
    private rejectedFull = 0;
    private cancelledQueued = 0;
    private readonly waiting = new Set<{ start(): void; cancel(error: unknown): void }>();

    constructor(private readonly concurrency: number, private readonly queueLimit = 100) {
        if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 100 ||
            !Number.isSafeInteger(queueLimit) || queueLimit < 0 || queueLimit > 10000) {
            throw new TypeError('Search requires backendConcurrency 1..100 and backendQueueLimit 0..10000');
        }
    }

    snapshot(): BackendSearchStats {
        return { enabled: true, closed: this.closed, concurrency: this.concurrency, queueLimit: this.queueLimit,
            active: this.active, queued: this.waiting.size, peakActive: this.peakActive, peakQueued: this.peakQueued,
            admitted: this.admitted, settled: this.settled, rejectedFull: this.rejectedFull, cancelledQueued: this.cancelledQueued };
    }

    run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            if (this.closed) { reject(new Error('Search service is shut down')); return; }
            signal.throwIfAborted();
            if (this.active >= this.concurrency && this.waiting.size >= this.queueLimit) {
                this.rejectedFull++;
                reject(Object.assign(new Error('Backend search queue is full'), { code: 'SEARCH_QUEUE_FULL' }));
                return;
            }

            const detach = (): boolean => {
                const removed = this.waiting.delete(waiter);
                signal.removeEventListener('abort', abort);
                return removed;
            };
            const abort = (): void => waiter.cancel(signal.reason ?? new Error('Search aborted'));
            const waiter: { start(): void; cancel(error: unknown): void } = {
                cancel: (error: unknown) => {
                    if (detach()) this.cancelledQueued++;
                    reject(error);
                },
                start: () => {
                    detach();
                    this.active++;
                    this.admitted++;
                    this.peakActive = Math.max(this.peakActive, this.active);
                    const release = () => {
                        this.active--;
                        this.settled++;
                        if (!this.closed) this.waiting.values().next().value?.start();
                    };
                    void Promise.resolve().then(() => {
                        signal.throwIfAborted();
                        if (this.closed) throw new Error('Search service is shut down');
                        return operation();
                    }).then(value => { release(); resolve(value); }, error => { release(); reject(error); });
                },
            };
            if (this.active < this.concurrency) waiter.start();
            else {
                this.waiting.add(waiter);
                this.peakQueued = Math.max(this.peakQueued, this.waiting.size);
                signal.addEventListener('abort', abort, { once: true });
                if (signal.aborted) abort();
            }
        });
    }

    close(): void {
        this.closed = true;
        const error = new Error('Search service is shut down');
        for (const waiter of this.waiting) waiter.cancel(error);
    }
}
