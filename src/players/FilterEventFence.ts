import { isDeepStrictEqual } from 'node:util';
import type { IFilters } from '../typings/Interfaces';
import type { Player } from '../entities/Player';
import { playerCommandRevision } from './PlayerCommandQueue';
import { pendingIdleFilterRecovery } from './IdleFilterRecovery';

// SDK setters and queued requests have distinct lifetimes. These counters
// do not imply that NodeLink sends a request ID or an event sequence number.
const revisions = new WeakMap<object, number>();
const requests = new WeakMap<object, number>();
const writes = new WeakMap<Player, { revision: number; current: () => boolean; idle?: symbol }>();

export function filterIntentRevision(filters: object): number {
    return revisions.get(filters) ?? 0;
}

export function markFilterIntent(filters: object): void {
    revisions.set(filters, filterIntentRevision(filters) + 1);
}

export function tagFilterRequest(request: object, filters: object): void {
    requests.set(request, filterIntentRevision(filters));
}

export function filterRequestRevision(request: object, filters: object): number {
    return requests.get(request) ?? filterIntentRevision(filters);
}

export function rememberFilterWrite(player: Player, revision: number, current: () => boolean): void {
    writes.set(player, { revision, current, idle: pendingIdleFilterRecovery(player) });
}

/** Do not adopt an echo of a superseded SDK intent, or an unowned idle configuration. */
export function filterEventAllowed(player: Player): boolean {
    const write = writes.get(player);
    const current = write?.current() === true;
    const idle = pendingIdleFilterRecovery(player);
    if (idle !== undefined && (!current || write?.idle !== idle)) return false;
    return !current || write?.revision === filterIntentRevision(player.filters);
}

/** Raw/plugin/debug listeners run before the legacy mutation. Compare the
 * detached direct state as well as the setter and command revisions, so even
 * a direct property edit in such a callback cannot be overwritten. */
export function captureFilterEventFence(player: Player): () => boolean {
    const revision = filterIntentRevision(player.filters);
    const command = playerCommandRevision(player);
    let state: object;
    try { state = structuredClone(player.filters.toJSON()); } catch { return () => false; }
    return () => {
        try {
            return filterEventAllowed(player) && filterIntentRevision(player.filters) === revision &&
                playerCommandRevision(player) === command && isDeepStrictEqual(state, player.filters.toJSON());
        } catch { return false; }
    };
}

/** Compare effective target settings and setter revisions through the migration
 * commit boundary. An accepted gateway echo may populate equivalent direct
 * fields of a preset; only the effective payload (not its local representation)
 * needs to stay identical. This is not a remote DSP readback. */
export function captureMigrationFilterIntent(player: Player, projected?: IFilters): () => boolean {
    const revision = filterIntentRevision(player.filters);
    let settings: IFilters;
    try { settings = structuredClone(projected ?? player.filters.toPayload({ compatibleOnly: true })); }
    catch { return () => false; }
    return () => {
        try {
            return filterIntentRevision(player.filters) === revision &&
                isDeepStrictEqual(settings, player.filters.toPayload({ compatibleOnly: true }));
        } catch { return false; }
    };
}
