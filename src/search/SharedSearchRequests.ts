type Subscriber<T> = {
    resolve(value: T): void;
    reject(error: unknown): void;
};

type Entry<T> = {
    controller: AbortController;
    subscribers: Set<Subscriber<T>>;
};

/** Bounded, opt-in backend request coalescing with independent caller cancellation. */
export class SharedSearchRequests<T> {
    private readonly entries = new Map<string, Entry<T>>();
    private closed = false;

    private finish(key: string, entry: Entry<T>, deliver: (subscriber: Subscriber<T>) => void): void {
        // A late response from an abandoned backend must not remove its replacement.
        if (this.entries.get(key) === entry) this.entries.delete(key);
        for (const subscriber of entry.subscribers) deliver(subscriber);
        entry.subscribers.clear();
    }

    async run(key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<T>): Promise<T> {
        if (this.closed) throw new Error('Search service is shut down');
        signal.throwIfAborted();
        let entry = this.entries.get(key);
        if (!entry) {
            if (this.entries.size >= 128) return load(signal);
            const created: Entry<T> = { controller: new AbortController(), subscribers: new Set() };
            entry = created;
            this.entries.set(key, created);
            // One completion handler per backend operation, not one retained
            // Promise reaction and shared AbortSignal listener per subscriber.
            void Promise.resolve().then(() => {
                created.controller.signal.throwIfAborted();
                return load(created.controller.signal);
            }).then(
                value => this.finish(key, created, subscriber => subscriber.resolve(value)),
                error => this.finish(key, created, subscriber => subscriber.reject(error))
            );
        }
        const shared = entry;
        return new Promise<T>((resolve, reject) => {
            const cleanup = () => {
                shared.subscribers.delete(subscriber);
                signal.removeEventListener('abort', abort);
            };
            const subscriber: Subscriber<T> = {
                resolve(value) { cleanup(); resolve(value); },
                reject(error) { cleanup(); reject(error); },
            };
            const abort = () => {
                subscriber.reject(signal.reason ?? new Error('Search aborted'));
                if (!shared.subscribers.size && this.entries.get(key) === shared) {
                    this.entries.delete(key);
                    shared.controller.abort(new Error('No search subscribers remain'));
                }
            };
            shared.subscribers.add(subscriber);
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
        });
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        const error = new Error('Manager is shut down');
        for (const [key, entry] of this.entries) {
            this.finish(key, entry, subscriber => subscriber.reject(error));
            entry.controller.abort(error);
        }
    }
}
