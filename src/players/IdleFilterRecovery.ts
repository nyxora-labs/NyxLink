import type { Player } from '../entities/Player';

// A local recovery obligation, not an acknowledgement of remote filter state.
// It is not persisted and can only be consumed by an acknowledged settings write.
const pending = new WeakMap<Player, symbol>();

export function requireIdleFilterRecovery(player: Player): void {
    pending.set(player, Symbol('idleFilterRecovery'));
}

export function pendingIdleFilterRecovery(player: Player): symbol | undefined {
    return pending.get(player);
}

export function confirmIdleFilterRecovery(player: Player, expected: symbol | undefined): void {
    if (expected !== undefined && pending.get(player) === expected) pending.delete(player);
}
