import type { IRESTLoadTracks } from '../typings/Interfaces';

export type SearchCachePolicy = { ttlMs: number; maxEntries: number; maxBytes: number };

export function searchCachePolicy(settings: { ttlMs: number; maxEntries?: number; maxBytes?: number }): SearchCachePolicy {
    const ttlMs = settings.ttlMs, maxEntries = settings.maxEntries ?? 100, maxBytes = settings.maxBytes === undefined ? 16 * 1024 * 1024 : settings.maxBytes;
    if (!Number.isFinite(ttlMs) || ttlMs < 1 || ttlMs > 3600000 ||
        !Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 1000 ||
        !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 128 * 1024 * 1024) {
        throw new TypeError('Search cache requires ttlMs 1..3600000, maxEntries 1..1000 and maxBytes 1..134217728');
    }
    return { ttlMs, maxEntries, maxBytes };
}

/** Retains only serialized JSON wire data; unusual non-JSON metadata bypasses caching. */
export class SearchCache {
    private readonly entries = new Map<string, { owner: number; expires: number; data: Buffer; bytes: number }>();
    private bytes = 0;

    private delete(key: string): void {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.bytes -= entry.bytes;
        this.entries.delete(key);
    }

    clear(): void { this.entries.clear(); this.bytes = 0; }

    clearOwner(owner: number): void {
        for (const [key, entry] of this.entries) if (entry.owner === owner) this.delete(key);
    }

    private trim(policy: SearchCachePolicy, now: number): void {
        for (const [key, entry] of this.entries) if (entry.expires <= now) this.delete(key);
        while (this.entries.size > policy.maxEntries || this.bytes > policy.maxBytes) {
            const oldest = this.entries.keys().next();
            if (oldest.done) break;
            this.delete(oldest.value);
        }
    }

    get(key: string, policy: SearchCachePolicy, now = Date.now()): IRESTLoadTracks | undefined {
        this.trim(policy, now);
        const entry = this.entries.get(key);
        if (!entry) return undefined;
        this.entries.delete(key);
        this.entries.set(key, entry);
        return JSON.parse(entry.data.toString('utf8')) as IRESTLoadTracks;
    }

    set(key: string, owner: number, response: IRESTLoadTracks, policy: SearchCachePolicy, now = Date.now()): void {
        this.trim(policy, now);
        if (!['track', 'search', 'playlist'].includes(response.loadType)) return;
        try {
            const value = structuredClone(response);
            const tracks = value.loadType === 'track' ? [value.data] : value.loadType === 'search' ? value.data :
                value.loadType === 'playlist' ? value.data.tracks : [];
            for (const track of tracks) if (track.userData) delete track.userData.requester;
            // Reject non-JSON values rather than silently changing their semantics.
            const json = JSON.stringify(value, function (this: Record<string, unknown>, name, item) {
                const original = this[name];
                if (original === undefined || typeof original === 'bigint' || typeof original === 'function' ||
                    typeof original === 'symbol' || typeof original === 'number' && (!Number.isFinite(original) || Object.is(original, -0)) ||
                    original !== null && typeof original === 'object' && !Array.isArray(original) &&
                    Object.getPrototypeOf(original) !== Object.prototype && Object.getPrototypeOf(original) !== null) {
                    throw new TypeError('Non-JSON search metadata');
                }
                return item;
            });
            if (typeof json !== 'string') return;
            const bytes = Buffer.byteLength(key) + Buffer.byteLength(json);
            if (bytes > policy.maxBytes) return;
            const data = Buffer.from(json, 'utf8');
            this.delete(key);
            while (this.entries.size >= policy.maxEntries || this.bytes + bytes > policy.maxBytes) {
                const oldest = this.entries.keys().next();
                if (oldest.done) break;
                this.delete(oldest.value);
            }
            this.entries.set(key, { owner, expires: now + policy.ttlMs, data, bytes });
            this.bytes += bytes;
        } catch { /* Non-JSON plugin metadata is returned without caching. */ }
    }
}
