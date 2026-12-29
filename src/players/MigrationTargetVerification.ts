import { isDeepStrictEqual } from 'node:util';
import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import type { INodeFailoverReport } from '../typings/Interfaces';
import { validatePlayerRead } from '../backends/ProtocolValidation';
import { awaitWithAbort } from '../tracks/AbortableLookup';
import { capturePlaybackReadback, playbackStateReconciliation, supportsPlaybackReadback, type PlaybackStateReconciliation } from './PlaybackStateReconciliation';

type Verification = NonNullable<INodeFailoverReport['targetVerification']>;

/** A bounded read of persisted target settings, never a claim of audible synchronization. */
export async function verifyMigrationTarget(player: Player, node: Node, signal: AbortSignal, active: () => boolean):
    Promise<{ report: Verification; current: () => boolean }> {
    const track = player.current;
    const local = capturePlaybackReadback(player);
    // Voice connection and playback position can progress independently of local intent.
    const intent = (state: ReturnType<typeof capturePlaybackReadback>) => ({
        ...state, connected: undefined,
        track: state.track && { ...state.track, position: undefined }
    });
    const expected = intent(local);
    const current = (): boolean => {
        try {
            return !signal.aborted && active() && node.connected && !node.destroyed && player.node === node &&
                player.current === track && isDeepStrictEqual(expected, intent(capturePlaybackReadback(player)));
        } catch { return false; }
    };
    const result = (status: Verification['status'], observation?: PlaybackStateReconciliation) =>
        ({ report: { status, ...(observation ? { observation } : {}) }, current });
    if (!current()) return result('cancelled');
    if (!supportsPlaybackReadback(node)) return result('unsupported');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
    let observation: PlaybackStateReconciliation;
    try {
        const raw = await awaitWithAbort(node.rest.getPlayer(player.guildId, { signal: deadline, timeoutMs: 2000 }), deadline);
        if (!current()) return result('cancelled');
        if (raw === null) return result('unavailable');
        validatePlayerRead(raw, player.guildId);
        observation = playbackStateReconciliation(node, local, 'read', raw);
    } catch {
        return result(current() ? 'unavailable' : 'cancelled');
    }
    const { playback, filters, nativeAudio } = observation;
    const core = [playback.track, playback.volume, playback.paused];
    const native = Object.values(nativeAudio.controls);
    const nativeFilters = Object.values(filters.nativeControls);
    if (core.includes('mismatch') || playback.voiceChannel === 'mismatch' || filters.status === 'mismatch' ||
        nativeFilters.includes('mismatch') || native.includes('mismatch')) return result('mismatch', observation);
    if (!core.every(value => value === 'match')) return result('unavailable', observation);
    const partial = playback.voiceChannel === 'unknown' || filters.status !== 'match' || filters.suspended ||
        nativeFilters.includes('unknown') || native.includes('unknown') || native.includes('unobservable');
    return result(partial ? 'partial' : 'verified', observation);
}
