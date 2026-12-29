import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import { playbackGuard } from '../players/PlaybackGuard';
import { playerCommandRevision } from '../players/PlayerCommandQueue';
import { awaitWithAbort } from '../tracks/AbortableLookup';
import { validatePlayerRead } from '../backends/ProtocolValidation';
import { validateMixLayers } from '../backends/NodeLinkMixContracts';
import { disabledNodeLinkFading, type NodeLinkPreflightResult } from './NodeLinkRebalancePreflight';
import { NodeState } from '../typings/types';

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const verifiedRelease = (node: Node): boolean =>
    node.backend?.kind === 'lavalink' && node.backend.version === '4.3.0' && !node.isNodeLink ||
    node.backend?.kind === 'nodelink' && node.backend.version === '3.10.0' && node.isNodeLink;

/** First cross-backend maintenance policy: do not infer portability of queued,
 * historical, native or externally managed playback state. */
export function canCrossBackendRebalance(player: Player, source: Node, target: Node): boolean {
    try {
        if (player.manager.options.node?.autoRebalanceCrossBackend !== true || player.node !== source ||
            !verifiedRelease(source) || !verifiedRelease(target) || source.backend?.kind === target.backend?.kind ||
            source.state !== NodeState.READY || target.state !== NodeState.READY || !source.connected || !target.connected ||
            !source.sessionId || !target.sessionId || source.destroyed || target.destroyed ||
            player.queue.size !== 0 || player.previous.length !== 0 || !player.canRebalancePortableAudio() ||
            !player.voice.sessionId || !player.voice.token || !player.voice.endpoint ||
            source.isNodeLink && source.backend?.featureStatus('mix:list') === 'unavailable') return false;
        if (!player.current) return !player.playing;
        if (!player.paused) return false;
        const track = player.current, info = track.getInfo();
        return (!track.backend || track.backend === source.backend?.kind) && track.pluginInfo?.needsStream !== true &&
            typeof info.uri === 'string' && /^https?:\/\//i.test(info.uri) && !!info.identifier && !!info.sourceName &&
            source.backend?.supports('source:' + info.sourceName.toLowerCase()) === true &&
            target.backend?.supports('source:' + info.sourceName.toLowerCase()) === true &&
            info.isStream === false && info.isSeekable === true && Number.isFinite(info.length) && info.length > 0 &&
            Number.isFinite(info.position) && info.position >= 0 && info.length - info.position >= 2000;
    } catch { return false; }
}

/** One confirmed player read, plus a mix read for NodeLink. No credentials leave this function. */
export async function checkCrossBackendRebalance(player: Player, source: Node, target: Node,
    valid: () => boolean): Promise<NodeLinkPreflightResult> {
    const guard = playbackGuard(player), ticket = guard.ticket, revision = playerCommandRevision(player);
    const track = player.current, paused = player.paused, playing = player.playing;
    const sourceSession = source.sessionId, sourceSocket = source.socket, sourceBackend = source.backend;
    const targetSession = target.sessionId, targetSocket = target.socket, targetBackend = target.backend;
    const manager = player.manager;
    const current = () => valid() && !player.destroyed && !manager.destroyed &&
        player.current === track && player.paused === paused && player.playing === playing &&
        guard.isCurrent(ticket) && playerCommandRevision(player) === revision && player.pendingCommands === 0 &&
        manager.players.get(player.guildId) === player && manager.nodes.nodes.get(source.identifier) === source &&
        manager.nodes.nodes.get(target.identifier) === target &&
        source.sessionId === sourceSession && source.socket === sourceSocket && source.backend === sourceBackend &&
        target.sessionId === targetSession && target.socket === targetSocket && target.backend === targetBackend &&
        canCrossBackendRebalance(player, source, target);
    if (!current()) return 'cancelled';
    const abort = new AbortController();
    const signal = AbortSignal.any([guard.signal, abort.signal, AbortSignal.timeout(2000)]);
    try {
        const [raw, mixes] = await awaitWithAbort(Promise.all([
            source.rest.getPlayer(player.guildId, { signal, timeoutMs: 2000 }),
            source.isNodeLink ? source.rest.getMixLayers(player.guildId, { signal, timeoutMs: 2000 }) : Promise.resolve(null),
        ]), signal);
        if (!current()) return 'cancelled';
        if (raw === null || source.isNodeLink && mixes === null) return 'unavailable';
        validatePlayerRead(raw, player.guildId);
        const remote = raw as unknown as Record<string, unknown>;
        if (raw.paused !== paused || raw.volume !== player.volume || raw.state.connected !== true ||
            !Number.isFinite(raw.state.ping) || raw.state.ping < 0 || raw.state.ping > 1000) return 'unsafe';
        if (track) {
            const local = track.getInfo(), remoteTrack = remote.track;
            if (!object(remoteTrack) || remoteTrack.encoded !== track.encoded || !object(remoteTrack.info) ||
                remoteTrack.info.isSeekable !== true || remoteTrack.info.isStream !== false ||
                remoteTrack.info.length !== local.length || Math.abs(raw.state.position - local.position) > 1000 ||
                remoteTrack.endTime != null && remoteTrack.endTime !== 0 ||
                remoteTrack.audioTrackId != null || remoteTrack.language != null) return 'unsafe';
        } else if (remote.track !== null) return 'unsafe';
        if (!object(remote.filters)) return 'unsafe';
        if (source.isNodeLink) {
            validateMixLayers(mixes);
            if (mixes === null || mixes.mixes.length !== 0 ||
                !Object.entries(remote.filters).every(([key, value]) => key === 'filters' && object(value) && Object.keys(value).length === 0) ||
                !disabledNodeLinkFading(remote.fading) || !object(remote.crossfade) || remote.crossfade.enabled !== false ||
                remote.loudnessNormalizer !== false || remote.ducking !== undefined && remote.ducking !== false ||
                remote.nextTrack != null) return 'unsafe';
        } else if (Object.keys(remote.filters).length !== 0) return 'unsafe';
        return 'safe';
    } catch {
        return current() && !guard.signal.aborted ? 'unavailable' : 'cancelled';
    } finally { abort.abort(); }
}

type Permit = { target: Node; ticket: number; verify: () => boolean };
const permits = new WeakMap<Player, Permit>();

/** Bridge the read-only admission and queued transaction without changing the
 * public transfer signature. A different user transfer cannot consume this permit. */
export function authorizeCrossBackendRebalance(player: Player, source: Node, target: Node): () => void {
    const track = player.current, position = track?.getInfo().position, paused = player.paused, playing = player.playing;
    const revision = playerCommandRevision(player), volume = player.volume, channel = player.voiceChannelId;
    const voice = { session: player.voice.sessionId, token: player.voice.token, endpoint: player.voice.endpoint };
    const sourceIdentity = [source.backend, source.sessionId, source.socket] as const;
    const targetIdentity = [target.backend, target.sessionId, target.socket] as const;
    const permit: Permit = { target, ticket: playbackGuard(player).ticket + 1, verify: () =>
        player.manager.options.node?.autoRebalance === true && canCrossBackendRebalance(player, source, target) &&
        playerCommandRevision(player) === revision + 1 && player.pendingCommands === 1 &&
        player.current === track && track?.getInfo().position === position && player.paused === paused &&
        player.playing === playing && player.volume === volume && player.voiceChannelId === channel &&
        player.voice.sessionId === voice.session && player.voice.token === voice.token && player.voice.endpoint === voice.endpoint &&
        source.backend === sourceIdentity[0] && source.sessionId === sourceIdentity[1] && source.socket === sourceIdentity[2] &&
        target.backend === targetIdentity[0] && target.sessionId === targetIdentity[1] && target.socket === targetIdentity[2] };
    permits.set(player, permit);
    return () => { if (permits.get(player) === permit) permits.delete(player); };
}

export function takeCrossBackendPermit(player: Player, target: Node, ticket: number): (() => boolean) | undefined {
    const permit = permits.get(player);
    if (!permit || permit.target !== target || permit.ticket !== ticket) return undefined;
    permits.delete(player);
    return permit.verify;
}
