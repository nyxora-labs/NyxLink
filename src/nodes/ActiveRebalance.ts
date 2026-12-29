import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import type { Track } from '../entities/Track';
import { playbackGuard } from '../players/PlaybackGuard';
import { NodeState } from '../typings/types';

// Local reception time, never backend wall-clock synchronization. Two advancing
// observations are required within this window before any active transfer.
const maxAgeMs = 15000;
const minimumSampleIntervalMs = 1000;
const minimumStartMs = 5000;
const minimumRemainingMs = 30000;
type Progress = {
    node: Node;
    track: Track;
    session: Node['sessionId'];
    socket: Node['socket'];
    backend: Node['backend'];
    ticket: number;
    receivedAt: number;
    backendTime: number;
    position: number;
    advancing: boolean;
};
const progress = new WeakMap<Player, Progress>();
type PlayerState = { connected: boolean; position: number; time: number; ping: number };

function enabled(player: Player, source: Node): boolean {
    const options = player.manager.options.node;
    return options?.autoRebalance === true && options.autoRebalancePlaying === true &&
        (source.backend?.kind === 'lavalink' || source.backend?.kind === 'nodelink' &&
            source.backend.version === '3.10.0' && options.autoRebalancePlayingNodeLink === true);
}

function samePlayback(player: Player, source: Node, entry: Progress): boolean {
    return player.node === source && player.current === entry.track && entry.node === source &&
        source.sessionId === entry.session && source.socket === entry.socket && source.backend === entry.backend &&
        playbackGuard(player).isCurrent(entry.ticket);
}

function validOwner(player: Player, source: Node): boolean {
    return !player.destroyed && !player.manager.destroyed && !source.destroyed && source.connected &&
        source.state === NodeState.READY && player.node === source && player.connected &&
        player.manager.players.get(player.guildId) === player &&
        player.manager.nodes.nodes.get(source.identifier) === source && !!source.sessionId &&
        player.playing && !player.paused && !player.isResuming && player.pendingCommands === 0 &&
        !!player.voice.sessionId && !!player.voice.token && !!player.voice.endpoint &&
        !player.voice.isMoving && !player.voice.wasRecentlyMoved();
}

export function clearActiveRebalanceProgress(player: Player): void {
    progress.delete(player);
}

/** Record only accepted gateway state for the exact observed track and intent. */
export function observeActiveRebalanceProgress(player: Player, source: Node, track: Track | null,
    ticket: number, state: PlayerState, now = Date.now()): void {
    if (!enabled(player, source) || !track || player.current !== track ||
        !playbackGuard(player).isCurrent(ticket) || !validOwner(player, source) ||
        !state.connected || !Number.isFinite(now) || !Number.isFinite(state.position) ||
        !Number.isFinite(state.time) || state.position < 0 || state.time < 0 ||
        !Number.isFinite(state.ping) || state.ping < 0 || state.ping > 1000 ||
        track.getInfo().position !== state.position) {
        progress.delete(player);
        return;
    }
    const previous = progress.get(player);
    // Repeated/future/out-of-order local or backend samples never count as progress.
    const advancing = !!previous && samePlayback(player, source, previous) && now - previous.receivedAt >= minimumSampleIntervalMs &&
        now - previous.receivedAt <= maxAgeMs && state.time > previous.backendTime &&
        state.position > previous.position;
    progress.set(player, {
        node: source, track, session: source.sessionId, socket: source.socket, backend: source.backend,
        ticket, receivedAt: now, backendTime: state.time, position: state.position, advancing,
    });
}

/** Same-backend opt-in first stage. Never claims continuity or audio quality. */
export function canRebalancePlaying(player: Player, source: Node, now = Date.now()): boolean {
    if (!enabled(player, source) || !validOwner(player, source)) return false;
    const entry = progress.get(player);
    if (!entry || !entry.advancing || !samePlayback(player, source, entry) ||
        now < entry.receivedAt || now - entry.receivedAt > maxAgeMs) return false;
    const info = entry.track.getInfo();
    // A local seek, track replacement, or timescale change cannot borrow a stale
    // observation. Do not attempt live streams or custom transition state.
    if (info.position !== entry.position || info.isSeekable !== true || info.isStream !== false || entry.track.pluginInfo?.needsStream === true ||
        entry.track.backend !== undefined && entry.track.backend !== source.backend?.kind ||
        !Number.isFinite(info.length) || info.position < minimumStartMs ||
        info.length - info.position < minimumRemainingMs + (now - entry.receivedAt)) return false;
    if (source.backend?.kind === 'nodelink' && !player.canRebalanceNodeLinkAudio()) return false;
    if (player.getCrossfade()?.enabled || player.getNextTrack() ||
        player.filters.pluginFilters && Object.keys(player.filters.pluginFilters).length > 0 ||
        player.filters.timescale && ((player.filters.timescale.speed ?? 1) !== 1 || (player.filters.timescale.rate ?? 1) !== 1) ||
        player.voice.isMoving || player.stuckDetectionCount > 0 || player.silentDetectionCount > 0) return false;
    return true;
}
