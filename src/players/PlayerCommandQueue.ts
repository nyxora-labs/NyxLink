const revisions = new WeakMap<object, number>();
export function playerCommandRevision(owner: object): number { return revisions.get(owner) ?? 0; }

/** A rejected operation is reported to its caller without blocking later commands. */
export class PlayerCommandQueue {
    private tail: Promise<void> = Promise.resolve();
    private count = 0;
    constructor(private readonly owner?: object) {}
    public get pending(): number { return this.count; }

    public enqueue<T>(operation: () => Promise<T>): Promise<T> {
        if (this.owner) revisions.set(this.owner, playerCommandRevision(this.owner) + 1);
        this.count++;
        const result = this.tail.then(operation).finally(() => { this.count--; });
        this.tail = result.then(() => undefined, () => undefined);
        return result;
    }
}
