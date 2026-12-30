/** Manager-local FIFO for backend search dispatch only. Active work owns its slot until settlement. */
export class SearchAdmission {
    private active = 0;
    private closed = false;
    private readonly waiting = new Set<{ start(): void; cancel(error: unknown): void }>();

    constructor(private readonly concurrency: number, private readonly queueLimit = 100) {
        if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 100 ||
            !Number.isSafeInteger(queueLimit) || queueLimit < 0 || queueLimit > 10000) {
            throw new TypeError('Search requires backendConcurrency 1..100 and backendQueueLimit 0..10000');
        }
    }

    run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            if (this.closed) { reject(new Error('Search service is shut down')); return; }
            signal.throwIfAborted();
            if (this.active >= this.concurrency && this.waiting.size >= this.queueLimit) {
                reject(Object.assign(new Error('Backend search queue is full'), { code: 'SEARCH_QUEUE_FULL' }));
                return;
            }

            const detach = (): void => {
                this.waiting.delete(waiter);
                signal.removeEventListener('abort', abort);
            };
            const abort = (): void => waiter.cancel(signal.reason ?? new Error('Search aborted'));
            const waiter: { start(): void; cancel(error: unknown): void } = {
                cancel: (error: unknown) => { detach(); reject(error); },
                start: () => {
                    detach();
                    this.active++;
                    void Promise.resolve().then(() => {
                        signal.throwIfAborted();
                        if (this.closed) throw new Error('Search service is shut down');
                        return operation();
                    }).then(resolve, reject).finally(() => {
                        this.active--;
                        if (!this.closed) this.waiting.values().next().value?.start();
                    });
                },
            };
            if (this.active < this.concurrency) waiter.start();
            else {
                this.waiting.add(waiter);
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
