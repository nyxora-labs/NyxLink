import { observeOperation } from '../observability/OpenTelemetry';
import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import { playbackGuard } from '../players/PlaybackGuard';
import { NodeSelector } from './NodeSelector';
import type { Manager } from '../core/Manager';
import { RecoveryQueue } from './RecoveryQueue';
import { RecoveryAdmission } from './RecoveryAdmission';
import { recoveryPressure, reserveRecovery } from './RecoveryPressure';
import { retryDelay, retryJitter } from './RetryDelay';
import { readNodeLoadTrend } from './NodeLoadTrend';
import { NodeHealthMonitor } from './NodeHealthMonitor';
import { NodeState } from '../typings/types';
import { beginRebalance } from './RebalanceTelemetry';
import { canRebalancePlaying } from './ActiveRebalance';
import { checkNodeLinkActiveRebalance, supportsSimpleNodeLinkMove } from './NodeLinkRebalancePreflight';
import { authorizeCrossBackendRebalance, canCrossBackendRebalance, checkCrossBackendRebalance } from './CrossBackendRebalance';
import { playerCommandRevision } from '../players/PlayerCommandQueue';
import type { INodeRebalanceReport } from '../typings/Interfaces';

export type FailoverOptions = { maxAttempts?: number; retryDelayMs?: number; retryJitter?: number; preserveOnFailure?: boolean };
export type FailoverResult = { status: 'recovered' | 'failed' | 'cancelled'; attempts: number; node?: Node; reason?: 'queue-full' };
const pending = new WeakMap<Player, Promise<FailoverResult>>();
const queues = new WeakMap<Manager, { queue: RecoveryQueue<FailoverResult>; admission: RecoveryAdmission }>();

function coordinatorFor(manager: Manager) {
    let coordinator = queues.get(manager);
    if (!coordinator) {
        const settings = manager.options.node;
        coordinator = {
            queue: new RecoveryQueue<FailoverResult>(settings?.recoveryConcurrency, settings?.recoveryQueueLimit),
            admission: new RecoveryAdmission(settings?.recoveryConcurrencyPerNode),
        };
        queues.set(manager, coordinator);
    }
    return coordinator;
}

// A discretionary migration must not consume a queued disaster-recovery slot,
// supersede an already queued player command, or move a guild repeatedly.
const rebalancing = new WeakSet<Manager>();
const sourceCooldown = new WeakMap<Node, number>();
const playerCooldown = new WeakMap<Player, number>();
const sourceCooldownMs = 120000;
const playerCooldownMs = 300000;

function mayRebalance(source: Node, now: number): boolean {
    return source.manager.options.node?.autoRebalance === true &&
        !source.manager.destroyed && readNodeLoadTrend(source, now).rebalanceCandidate &&
        now >= (sourceCooldown.get(source) ?? 0);
}

function eligiblePlayback(player: Player, source: Node, now: number): boolean {
    return !player.playing || player.paused || canRebalancePlaying(player, source, now);
}

function eligiblePlayer(player: Player, source: Node, now: number): boolean {
    return !player.destroyed && player.node === source &&
        player.manager.players.get(player.guildId) === player && !pending.has(player) &&
        player.pendingCommands === 0 && !player.isResuming &&
        eligiblePlayback(player, source, now) && now >= (playerCooldown.get(player) ?? 0);
}

function hasHeadroom(node: Node, options: NonNullable<Manager['options']['node']>, now: number): boolean {
    const health = NodeHealthMonitor.inspect(node, options, now);
    return health.state === 'healthy' &&
        health.cpuPercent !== undefined && health.cpuPercent < (options.maxCpuLoad ?? 80) * 0.85 &&
        health.memoryPercent !== undefined && health.memoryPercent < (options.maxMemoryUsage ?? 90) * 0.85;
}

function rebalanceDestination(source: Node, player: Player, admission: RecoveryAdmission, now: number): Node | undefined {
    const options = source.manager.options.node ?? {};
    const saturated = new Set(admission.saturated(source.manager.nodes.nodes.values()));
    const candidates = [...source.manager.nodes.nodes.values()].filter(node => {
        if (node === source || !source.backend || !node.backend ||
            saturated.has(node.identifier) || recoveryPressure(node, now) > 0 ||
            readNodeLoadTrend(node, now).state !== 'healthy') return false;
        if (!hasHeadroom(node, options, now)) return false;
        if (node.backend.kind !== source.backend.kind) return canCrossBackendRebalance(player, source, node);
        return source.backend.kind !== 'nodelink' || !player.playing || player.paused || supportsSimpleNodeLinkMove(source, node);
    });
    const selection = { ...player.nodeSelection, allowUnhealthyFallback: false };
    return NodeSelector.select(candidates.filter(node => node.backend?.kind === source.backend?.kind), options, selection) ??
        NodeSelector.select(candidates.filter(node => node.backend?.kind !== source.backend?.kind), options, selection);
}

/** Internal stats-driven, opt-in maintenance; no polling, backlog or destructive fallback. */
export function considerAutoRebalance(source: Node): void {
    const manager = source.manager;
    if (!mayRebalance(source, Date.now()) || rebalancing.has(manager)) return;
    try {
        const { queue, admission } = coordinatorFor(manager);
        const now = Date.now();
        const eligible = manager.players.filter(candidate => eligiblePlayer(candidate, source, now));
        // Prefer idle/paused players over every active player, even if registered later.
        const player = eligible.find(candidate => (!candidate.playing || candidate.paused) &&
            rebalanceDestination(source, candidate, admission, now)) ??
            eligible.find(candidate => rebalanceDestination(source, candidate, admission, now));
        if (!player) return;
        const ticket = playbackGuard(player).ticket;
        const operation = queue.tryRun(async () => {
            const at = Date.now();
            if (!mayRebalance(source, at) || !eligiblePlayer(player, source, at) ||
                !playbackGuard(player).isCurrent(ticket)) return { status: 'cancelled', attempts: 0 };
            const target = rebalanceDestination(source, player, admission, at);
            if (!target) return { status: 'cancelled', attempts: 0 };
            const crossBackend = source.backend?.kind !== target.backend?.kind;
            const sourceBackend = source.backend, targetBackend = target.backend;
            const sourceSession = source.sessionId, sourceSocket = source.socket, targetSession = target.sessionId, targetSocket = target.socket;
            const releaseSlot = admission.acquire(target);
            if (!releaseSlot) return { status: 'cancelled', attempts: 0 };
            sourceCooldown.set(source, at + sourceCooldownMs);
            playerCooldown.set(player, at + playerCooldownMs);
            const finish = beginRebalance(player, source, target);
            const guard = playbackGuard(player);
            let transferTicket = ticket;
            const outcome: Pick<INodeRebalanceReport, 'status' | 'reason'> = { status: 'failed', reason: 'transfer-error' };
            let releaseReservation: ((arrived: boolean) => void) | undefined;
            let releasePermit: (() => void) | undefined;
            const departed = () => player.destroyed || manager.destroyed ||
                manager.players.get(player.guildId) !== player || !guard.isCurrent(transferTicket) ||
                player.node !== source && player.node !== target;
            const destinationLive = () => manager.nodes.nodes.get(target.identifier) === target && target.state === NodeState.READY &&
                NodeSelector.matches(target, player.nodeSelection);
            try {
                await observeOperation(manager, 'nyxlink.rebalance', async () => {
                    try {
                        // Instrumentation is host code too: it may synchronously change intent.
                        if (departed() || player.node !== source || pending.has(player) ||
                            player.pendingCommands !== 0 || player.isResuming || !eligiblePlayback(player, source, Date.now()) ||
                            manager.options.node?.autoRebalance !== true || !readNodeLoadTrend(source).rebalanceCandidate) {
                            outcome.status = 'cancelled'; outcome.reason = 'intent-cancelled';
                            return outcome.status;
                        }
                        if (!destinationLive() || readNodeLoadTrend(target).state !== 'healthy' || recoveryPressure(target) > 0 ||
                            !hasHeadroom(target, manager.options.node ?? {}, Date.now())) {
                            outcome.status = 'cancelled'; outcome.reason = 'destination-unavailable';
                            return outcome.status;
                        }
                        if (source.backend !== sourceBackend || target.backend !== targetBackend) {
                            outcome.status = 'cancelled'; outcome.reason = 'intent-cancelled';
                            return outcome.status;
                        }
                        if (crossBackend) {
                            const revision = playerCommandRevision(player);
                            const valid = () => !departed() && !pending.has(player) && player.node === source &&
                                playerCommandRevision(player) === revision && manager.options.node?.autoRebalance === true &&
                                source.backend === sourceBackend && target.backend === targetBackend &&
                                source.sessionId === sourceSession && source.socket === sourceSocket &&
                                target.sessionId === targetSession && target.socket === targetSocket &&
                                canCrossBackendRebalance(player, source, target) && readNodeLoadTrend(source).rebalanceCandidate &&
                                destinationLive() && readNodeLoadTrend(target).state === 'healthy' &&
                                recoveryPressure(target) === 0 && hasHeadroom(target, manager.options.node ?? {}, Date.now());
                            const confirmation: { verify?: () => boolean } = {};
                            const result = await checkCrossBackendRebalance(player, source, target, valid, verify => { confirmation.verify = verify; });
                            if (!valid() || result !== 'safe' || !confirmation.verify?.()) {
                                outcome.status = 'cancelled';
                                outcome.reason = !valid() || result === 'cancelled' || result === 'safe' ? 'intent-cancelled' :
                                    result === 'unsafe' ? 'native-state-unsafe' : 'native-state-unavailable';
                                return outcome.status;
                            }
                        } else if (source.backend?.kind === 'nodelink' && player.playing && !player.paused) {
                            const revision = playerCommandRevision(player);
                            const targetSession = target.sessionId, targetSocket = target.socket, targetBackend = target.backend;
                            const valid = () => !departed() && !pending.has(player) && player.node === source &&
                                playerCommandRevision(player) === revision && player.playing && !player.paused &&
                                canRebalancePlaying(player, source) && readNodeLoadTrend(source).rebalanceCandidate &&
                                destinationLive() && target.sessionId === targetSession && target.socket === targetSocket &&
                                target.backend === targetBackend && readNodeLoadTrend(target).state === 'healthy' &&
                                recoveryPressure(target) === 0 && hasHeadroom(target, manager.options.node ?? {}, Date.now());
                            const result = await checkNodeLinkActiveRebalance(player, source, target, valid);
                            if (!valid()) {
                                outcome.status = 'cancelled'; outcome.reason = 'intent-cancelled';
                                return outcome.status;
                            }
                            if (result !== 'safe') {
                                outcome.status = 'cancelled';
                                outcome.reason = result === 'cancelled' ? 'intent-cancelled' :
                                    result === 'unsafe' ? 'native-state-unsafe' : 'native-state-unavailable';
                                return outcome.status;
                            }
                        }
                        releaseReservation = reserveRecovery(target);
                        if (crossBackend) releasePermit = authorizeCrossBackendRebalance(player, source, target);
                        const transferring = crossBackend ? player.transferNode(target, true) : player.transferNode(target);
                        // The transfer owns at most one new intent; never adopt a later command.
                        if (guard.ticket > ticket) transferTicket = ticket + 1;
                        const restored = await transferring;
                        if (restored && player.node === target && !player.destroyed && !manager.destroyed &&
                            manager.players.get(player.guildId) === player && destinationLive()) {
                            outcome.status = 'recovered'; outcome.reason = 'migrated';
                        } else if (departed()) {
                            outcome.status = 'cancelled'; outcome.reason = 'intent-cancelled';
                        } else {
                            outcome.status = 'failed'; outcome.reason = destinationLive() ? 'transfer-rejected' : 'destination-unavailable';
                        }
                    } catch {
                        outcome.status = departed() ? 'cancelled' : 'failed';
                        outcome.reason = outcome.status === 'cancelled' ? 'intent-cancelled' : 'transfer-error';
                    }
                    return outcome.status;
                }, outcome => outcome === 'recovered' ? 'success' : outcome === 'failed' ? 'error' : 'cancelled');
            } finally {
                try {
                    releasePermit?.();
                    releaseReservation?.(outcome.status === 'recovered');
                } finally {
                    releaseSlot();
                    finish(outcome.status, outcome.reason);
                }
            }
            return outcome.status === 'recovered' ? { status: outcome.status, attempts: 1, node: target } : { status: outcome.status, attempts: 1 };
        });
        if (!operation) return;
        rebalancing.add(manager);
        void operation.catch(() => {}).finally(() => rebalancing.delete(manager));
    } catch { /* Discretionary maintenance must not disrupt stats ingestion. */ }
}

/** A superseding playback command must release a recovery slot immediately. */
function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted || ms <= 0) return Promise.resolve();
    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal.addEventListener('abort', finish, { once: true });
        if (signal.aborted) finish();
    });
}

export class NodeFailover {
    public static move(player: Player, source: Node, options: FailoverOptions = player.manager.options.node?.failover ?? {}): Promise<FailoverResult> {
        const existing = pending.get(player);
        if (existing) return existing;
        const guard = playbackGuard(player);
        const ticket = guard.ticket;
        const intentSignal = guard.signal;
        const cancelled = () => player.destroyed || source.destroyed || player.manager.destroyed ||
            player.node !== source || !guard.isCurrent(ticket);
        // Publish the shared recovery before transfer callbacks can request it again.
        const operation = Promise.resolve().then(() => {
            if (cancelled()) return { status: 'cancelled' as const, attempts: 0 };
            const { queue, admission } = coordinatorFor(player.manager);
            return queue.run(() => {
                if (cancelled()) return Promise.resolve({ status: 'cancelled' as const, attempts: 0 });
                return observeOperation(player.manager, 'nyxlink.failover', () => this.attempt(player, source, options, admission),
                    result => result.status === 'recovered' ? 'success' : result.status === 'failed' ? 'error' : 'cancelled');
            }, () => {
                player.manager.emit('playerRecoveryFailed', player);
                return { status: 'failed', attempts: 0, reason: 'queue-full' };
            }, { signal: intentSignal, onCancel: () => ({ status: 'cancelled', attempts: 0 }) });
        }).finally(() => pending.delete(player));
        pending.set(player, operation);
        return operation;
    }

    private static async attempt(player: Player, source: Node, options: FailoverOptions, admission: RecoveryAdmission): Promise<FailoverResult> {
        const maxAttempts = options.maxAttempts ?? 3;
        const baseDelay = options.retryDelayMs ?? 0;
        const jitter = retryJitter(options.retryJitter !== undefined ? options.retryJitter : player.manager.options.node?.retryJitter);
        if (!Number.isInteger(maxAttempts) || maxAttempts < 0 || maxAttempts > 10 || !Number.isFinite(baseDelay) || baseDelay < 0 || baseDelay > 60000) {
            throw new TypeError('Failover requires maxAttempts 0..10 and retryDelayMs 0..60000');
        }
        const excluded = new Set([source.identifier]);
        // Unknown/confirmed identities cannot be treated as compatible codecs.
        for (const node of player.manager.nodes.nodes.values() as Iterable<Node>) {
            if (Boolean(node.backend) !== Boolean(source.backend)) excluded.add(node.identifier);
        }
        const guard = playbackGuard(player);
        let ticket = guard.ticket;
        let owner = source;
        const cancelled = () => player.destroyed || source.destroyed || player.manager.destroyed || !guard.isCurrent(ticket);
        let attempts = 0;
        while (attempts < maxAttempts) {
            if (cancelled() || player.node !== owner) return { status: 'cancelled', attempts };
            const selection = { ...player.nodeSelection, exclude: [...excluded], allowUnhealthyFallback: false };
            const observedVersion = admission.version;
            const saturated = admission.saturated(player.manager.nodes.nodes.values()).filter(id => !excluded.has(id));
            const target = player.manager.nodes.findNode({ ...selection, exclude: [...selection.exclude, ...saturated] });
            if (cancelled() || player.node !== owner) return { status: 'cancelled', attempts };
            if (!target) {
                // Saturation alone is not incompatibility or a failed attempt.
                // Check whether an eligible destination exists without the temporary cap.
                if (!saturated.length || !player.manager.nodes.findNode(selection)) break;
                if (cancelled() || player.node !== owner) return { status: 'cancelled', attempts };
                await admission.waitForChange(observedVersion, guard.signal);
                continue;
            }
            const releaseSlot = admission.acquire(target);
            if (!releaseSlot) {
                await admission.waitForChange(observedVersion, guard.signal);
                continue;
            }
            excluded.add(target.identifier);
            attempts++;
            const transferTicket = ticket + 1;
            let restored = false;
            let releaseReservation: ((arrived: boolean) => void) | undefined;
            try {
                releaseReservation = reserveRecovery(target);
                const transferring = player.transferNode(target);
                // transferNode owns one increment; a listener may already have issued a newer command.
                if (guard.ticket > ticket) ticket = transferTicket;
                restored = await transferring;
            } catch { /* A different candidate may still recover the snapshot. */ }
            finally {
                try {
                    releaseReservation?.(restored && player.node === target && !player.destroyed && !player.manager.destroyed &&
                        target.connected && !target.destroyed && player.manager.nodes.nodes.get(target.identifier) === target);
                } finally { releaseSlot(); }
            }
            if (player.destroyed || source.destroyed || player.manager.destroyed || !guard.isCurrent(ticket)) return { status: 'cancelled', attempts };
            if (restored && player.node === target) {
                if (player.manager.nodes.nodes.get(target.identifier) === target &&
                    NodeSelector.matches(target, player.nodeSelection)) {
                    return { status: 'recovered', attempts, node: target };
                }
                // A target may fail immediately after its restoration ACK.
                // It owns the player now: continue failover from that owner
                // rather than cancelling and leaving the player stranded.
                owner = target;
            } else if (player.node !== owner) {
                // A different command changed ownership. Do not steal it.
                return { status: 'cancelled', attempts };
            }
            // Exponential backoff: first failure uses baseDelay, subsequent failures grow.
            if (baseDelay && attempts < maxAttempts && !cancelled()) {
                await waitForRetry(retryDelay(baseDelay, attempts - 1, jitter, 60000), guard.signal);
            }
        }
        if (cancelled() || player.node !== owner) return { status: 'cancelled', attempts };
        player.manager.emit('playerRecoveryFailed', player);
        return { status: 'failed', attempts };
    }
}
