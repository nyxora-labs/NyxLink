import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import { playbackGuard } from '../players/PlaybackGuard';
import { playerCommandRevision } from '../players/PlayerCommandQueue';
import { awaitWithAbort } from '../tracks/AbortableLookup';
import { validatePlayerRead } from '../backends/ProtocolValidation';
import { validateMixLayers } from '../backends/NodeLinkMixContracts';
import { NodeState } from '../typings/types';

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The released runtime may act on track-end duration even when enabled is false. */
export function disabledNodeLinkFading(value: unknown): boolean {
    if (!object(value) || value.enabled !== false) return false;
    for (const key of ['trackStart','trackEnd','trackStop','seek','pause','resume']) {
        const section = value[key];
        if (section !== undefined && (!object(section) || section.duration !== undefined && section.duration !== 0)) return false;
    }
    return value.ducking === undefined || object(value.ducking) && value.ducking.enabled === false;
}

const plainFilters = (value: unknown): boolean => object(value) &&
    Object.entries(value).every(([key, entry]) => key === 'filters' && object(entry) && Object.keys(entry).length === 0);

export function supportsSimpleNodeLinkMove(source: Node, target: Node): boolean {
    // The read shape is verified for the released v3.10.0 contract, not a proposal.
    return source.backend?.kind === 'nodelink' && target.backend?.kind === 'nodelink' &&
        source.backend.version === '3.10.0' && target.backend.version === '3.10.0' &&
        source.backend.featureStatus('mix:list') !== 'unavailable' &&
        ['fading', 'crossfade', 'loudnessNormalizer', 'ducking'].every(feature =>
            target.backend?.featureStatus(feature) !== 'unavailable');
}

export type NodeLinkPreflightResult = 'safe' | 'unsafe' | 'unavailable' | 'cancelled';

/** One bounded, read-only check after recovery admission. Do not log raw player
 * objects: the released player endpoint also carries voice credentials.
 */
export async function checkNodeLinkActiveRebalance(player: Player, source: Node, target: Node,
    valid: () => boolean): Promise<NodeLinkPreflightResult> {
    const guard = playbackGuard(player), ticket = guard.ticket, commandRevision = playerCommandRevision(player);
    const track = player.current, sourceSession = source.sessionId, sourceSocket = source.socket, sourceBackend = source.backend;
    const targetSession = target.sessionId, targetSocket = target.socket, targetBackend = target.backend;
    const manager = player.manager;
    const current = () => valid() && !player.destroyed && !manager.destroyed && player.node === source &&
        player.current === track && guard.isCurrent(ticket) && playerCommandRevision(player) === commandRevision &&
        player.pendingCommands === 0 && source.sessionId === sourceSession && source.socket === sourceSocket &&
        source.backend === sourceBackend && target.sessionId === targetSession && target.socket === targetSocket &&
        target.backend === targetBackend && target.state === NodeState.READY && !target.destroyed &&
        manager.players.get(player.guildId) === player && manager.nodes.nodes.get(source.identifier) === source &&
        manager.nodes.nodes.get(target.identifier) === target;
    if (!track || !supportsSimpleNodeLinkMove(source, target) || !current()) return 'cancelled';
    if (!player.canRebalanceNodeLinkAudio()) return 'unsafe';
    const abort = new AbortController();
    const signal = AbortSignal.any([guard.signal, abort.signal, AbortSignal.timeout(2000)]);
    try {
        const [raw, mixes] = await awaitWithAbort(Promise.all([
            source.rest.getPlayer(player.guildId, { signal, timeoutMs: 2000 }),
            source.rest.getMixLayers(player.guildId, { signal, timeoutMs: 2000 }),
        ]), signal);
        if (!current() || !player.canRebalanceNodeLinkAudio()) return 'cancelled';
        if (raw === null || mixes === null) return 'unavailable';
        validatePlayerRead(raw, player.guildId);
        validateMixLayers(mixes);
        const remote = raw as unknown as Record<string, unknown>;
        const remoteTrack = remote.track;
        const local = track.getInfo();
        if (!object(remoteTrack) || remoteTrack.encoded !== track.encoded || raw.paused ||
            raw.state.connected !== true || !Number.isFinite(raw.state.ping) || raw.state.ping < 0 || raw.state.ping > 1000 ||
            Math.abs(raw.state.position - local.position) > 10000 || raw.volume !== player.volume ||
            local.length - raw.state.position < 30000 || !object(remoteTrack.info) ||
            remoteTrack.info.isSeekable !== true || remoteTrack.info.isStream !== false ||
            remoteTrack.info.length !== local.length ||
            remoteTrack.endTime !== undefined && remoteTrack.endTime !== null && remoteTrack.endTime !== 0 ||
            remoteTrack.audioTrackId != null || remoteTrack.language != null ||
            !disabledNodeLinkFading(remote.fading) || !object(remote.crossfade) || remote.crossfade.enabled !== false ||
            remote.loudnessNormalizer !== false || !plainFilters(remote.filters) || mixes.mixes.length !== 0 ||
            remote.ducking !== undefined && remote.ducking !== false || remote.nextTrack != null) return 'unsafe';
        return 'safe';
    } catch {
        return current() && !guard.signal.aborted ? 'unavailable' : 'cancelled';
    } finally {
        abort.abort();
    }
}
