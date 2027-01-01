import { isDeepStrictEqual } from 'node:util';
import { normalizeNodeLinkFading } from '../backends/NodeLinkFading';
import { captureMigrationFilterIntent, filterIntentRevision, filterRequestRevision, rememberFilterWrite } from '../players/FilterEventFence';
import { requireIdleFilterRecovery, pendingIdleFilterRecovery, confirmIdleFilterRecovery } from '../players/IdleFilterRecovery';
import { normalizeNativeAudioPreferences } from '../players/NativeAudioPreferences';
import { canSendNativeAudio, projectAdvancedAudio } from '../players/AdvancedAudioRecovery';
import { observeOperation } from '../observability/OpenTelemetry';
import { normalizeCrossfade, normalizeQueuePreload, type CrossfadeOptions, type QueuePreloadOptions } from '../backends/NodeLinkContracts';
import type { NodeLinkPlayerTelemetry } from '../backends/NodeLinkPlayerTelemetry';
import { preparePlayerUpdate, type PlayerUpdatePayload, type NodeLinkExtendedPlayerUpdate, type PlayerVoiceUpdate } from '../backends/ProtocolContracts';
import { migratePlayer, migrationRestart, migrationAudioSelection, migrationFilterCheckpoint, type RestartOptions } from "../players/PlayerMigration";
import { PlayerCommandQueue, playerCommandRevision } from "../players/PlayerCommandQueue";
import { nativeAudioReadbackContract, nativeAudioReconciliation, type NativeAudioReconciliation } from '../players/NativeAudioReconciliation';
import { capturePlaybackReadback, playbackStateReconciliation, supportsPlaybackReadback, type PlaybackStateReconciliation } from '../players/PlaybackStateReconciliation';
import { normalizePlaybackRepairOptions, planPlaybackRepair, repairFields, repairPatchFields, verifyPlaybackRepair, type PlaybackRepairOptions, type PlaybackRepairReport } from '../players/PlaybackRepair';
import { awaitWithAbort } from '../tracks/AbortableLookup';
import { ProtocolResponseError, validatePlayerRead } from '../backends/ProtocolValidation';
import { playbackGuard } from "../players/PlaybackGuard";
import { clearActiveRebalanceProgress } from '../nodes/ActiveRebalance';
import { readPortableFilterState } from '../backends/FilterPortability';
import { disabledNodeLinkFading } from '../nodes/NodeLinkRebalancePreflight';
import { playbackAttempt, type AudioSelection } from "../players/PlaybackAttempt";
import { readStoredAudioSelection, serializeActiveTrack } from '../players/ActiveTrackSnapshot';
import { NodeSelector, type NodeRequirements } from '../nodes/NodeSelector';
import { Node } from "./Node";
import { Queue } from "./Queue";
import { Manager } from "../core/Manager";
import { Structure, validate, decodeTrack, delay, nodeLinkOnlyError, type NodeLinkResponse } from "../Util";
import { PlayerLoop, VoiceState, VoiceConnectionState } from "../typings/types";
import { IPlayerConfig, IFadingOptions, NodeLinkFadingOptions, ILyricsData, IChapter, IMeaningResponse, IFilters } from "../typings/Interfaces";
import { Filters } from "./Filters";
import { Voice } from "./Voice";
import { Track } from "./Track";
import { TrackCodec } from '../tracks/TrackCodec';
import { TrackResolver } from '../tracks/TrackResolver';
import { VoiceReceiver, VoiceReceiverOptions } from "./VoiceReceiver";
import { PlayerSnapshotCodec, recordRevision, type PlayerSnapshot } from '../database/PlayerSnapshot';
import { mixCreateBody, validateMixCreated, validateMixLayers, type MixCreateOptions, type MixLayerCreated, type MixLayersResponse } from '../backends/NodeLinkMixContracts';
import { PlayerOperationCancelledError } from '../errors/PlayerOperationCancelledError';
import { isDisabledSource } from '../tracks/SourcePolicy';
import { desiredPreload, queuePreloadUnavailable, QueuePreloadScheduler } from '../players/QueuePreload';

export class Player {
    public readonly manager: Manager;
    public node: Node;
    public readonly nodeSelection: NodeRequirements;
    public readonly guildId: string;
    public readonly queue: Queue;
    public readonly filters: Filters;
    public readonly voice: Voice;
    public data: Record<string, unknown> = {};

    public voiceChannelId: string;
    public textChannelId: string;

    public playing: boolean = false;
    public paused: boolean = false;
    public connected: boolean = false;
    public destroyed: boolean = false;
    public volume: number = 100;
    public loop: PlayerLoop = "off";
    public loopCount?: number;
    public autoPlay: boolean = false;
    public autoLeave: boolean = false;
    public ping: number = -1;
    public isResuming: boolean = false;

    public current: Track | null = null;
    public previous: Track[] = [];
    public recommendations: Track[] = [];
    public historySize: number = 10;

    public lastActivityTime: number = Date.now();
    private readonly commands = new PlayerCommandQueue(this);
    public get pendingCommands(): number { return this.commands.pending; }
    private destructionPromise?: Promise<void>;
    /** Explicit play queued but not yet settled; seeks after it target that new play. */
    private pendingPlayTicket?: number;
    private lastSuccessfulExplicitPlayTicket?: number;
    private volumeRevision = 0;
    private optimisticVolumeRevision = 0;
    private fading?: NodeLinkFadingOptions;
    private crossfade?: CrossfadeOptions;
    private crossfadeAcknowledgement?: { config: CrossfadeOptions; current: () => boolean };
    private preloadRequiresClear = false;
    private nextTrack?: NonNullable<PlayerUpdatePayload['nextTrack']>;
    private nextTrackContext?: { current: () => boolean };
    private preloadOptions?: Required<QueuePreloadOptions>;
    private queuePreload?: { track: Track; node: Node; session: string; socket: Node['socket']; backend: Node['backend'] };
    private readonly preloadScheduler = new QueuePreloadScheduler();
    private get preloadJob(): Promise<void> | undefined { return this.preloadScheduler.pending; }
    private audioTrackId?: string;
    private loudnessNormalizer?: boolean;
    private ducking?: boolean;
    private readonly nativeAudioAcknowledgements: Partial<Record<'fading' | 'loudnessNormalizer' | 'ducking', { value: NodeLinkFadingOptions | boolean; current: () => boolean }>> = {};
    private nativeDuckingDisabledContext?: { current: () => boolean };
    private nativePreloadClearedContext?: { current: () => boolean };
    private endTime?: number;

    private healthCheckTimer?: NodeJS.Timeout;
    public lastPosition: number = 0;
    public lastPositionTime: number = Date.now();
    public stuckDetectionCount: number = 0;
    public silentDetectionCount: number = 0;
    private resumeDebounceTimer?: NodeJS.Timeout;
    private isResumeInProgress: boolean = false;
    private lastResumeAttempt: number = 0;

    constructor(manager: Manager, node: Node, config: IPlayerConfig) {
        NodeSelector.validate(config.nodeSelection);
        const requirements = config.nodeSelection ?? {};
        this.nodeSelection = Object.freeze({
            ...(requirements.backend !== undefined ? { backend: requirements.backend } : {}),
            ...(requirements.requiredCapabilities !== undefined ? { requiredCapabilities: Object.freeze([...requirements.requiredCapabilities]) } : {}),
            ...(requirements.region !== undefined ? { region: requirements.region } : {}),
            ...(requirements.regionPolicy !== undefined ? { regionPolicy: requirements.regionPolicy } : {}),
        });
        this.manager = manager;
        this.node = node;
        this.guildId = config.guildId;
        this.voiceChannelId = config.voiceChannelId;
        this.textChannelId = config.textChannelId || config.voiceChannelId;
        this.volume = config.volume ?? this.manager.options.defaultPlayer?.volume ?? 100;
        validate(this.volume, v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000, 'Player volume must be between 0 and 1000');
        this.set("selfDeaf", config.selfDeaf ?? this.manager.options.defaultPlayer?.selfDeaf ?? true);
        this.set("selfMute", config.selfMute ?? this.manager.options.defaultPlayer?.selfMute ?? false);
        this.autoPlay = config.autoPlay ?? this.manager.options.defaultPlayer?.autoPlay ?? false;
        this.autoLeave = config.autoLeave ?? this.manager.options.defaultPlayer?.autoLeave ?? false;
        this.loop = config.loop ?? this.manager.options.defaultPlayer?.loop ?? "off";
        if (config.loopCount !== undefined && (!Number.isSafeInteger(config.loopCount) || config.loopCount < 0)) {
            throw new TypeError('Loop count must be a non-negative safe integer');
        }
        if (config.loopCount === 0) this.loop = 'off';
        this.loopCount = this.loop === 'off' ? undefined : config.loopCount;
        // A stored preference is allowed on either backend; native operations remain gated.
        this.preloadOptions = config.queuePreload === undefined ? undefined : normalizeQueuePreload(config.queuePreload);
        this.crossfade = config.crossfade === undefined ? undefined : normalizeCrossfade(config.crossfade);
        const native = normalizeNativeAudioPreferences(config);
        this.fading = native.fading;
        this.loudnessNormalizer = native.loudnessNormalizer;
        this.ducking = native.ducking;
        this.audioTrackId = native.audioTrackId;
        this.historySize = this.manager.options.defaultPlayer?.historySize ?? 10;

        this.queue = new (Structure.get("Queue"))(this);
        this.filters = new (Structure.get("Filters"))(this);
        if (config.filters !== undefined) this.filters.restoreSnapshot(config.filters);
        this.voice = new Voice(this);

        if (config.current) {
            this.current = TrackCodec.restore(config.current);
            const selection = readStoredAudioSelection('audioTrackSelection' in config.current ? config.current.audioTrackSelection : undefined);
            if (selection) playbackAttempt(this).restoreAudioSelection(this.current.encoded, selection);
            // TrackCodec restores the explicit or embedded position, including zero.
            this.lastPosition = this.current.getInfo().position;
        }

        if (config.queue && Array.isArray(config.queue)) {
            for (const track of config.queue) {
                this.queue.add(TrackCodec.restore(track));
            }
        }

        if (config.previous && Array.isArray(config.previous)) {
            for (const track of config.previous) {
                this.previous.push(TrackCodec.restore(track));
            }
        }

        this.manager.emit("debug", `NyxLink > Player#constructor >> Player created for guild ${this.guildId} on node ${this.node.identifier} | autoPlay: ${this.autoPlay}, autoLeave: ${this.autoLeave}, loop: ${this.loop}`);

        this.startHealthCheck();
    }

    public startHealthCheck(): void {
        this.stopHealthCheck();
        if (this.destroyed) return;
        const interval = this.manager.options.playerHealth?.checkInterval ?? 30000;

        this.healthCheckTimer = setInterval(() => {
            this.performHealthCheck();
        }, interval);
    }

    public stopHealthCheck(): void {
        if (this.healthCheckTimer) {
            clearInterval(this.healthCheckTimer);
            this.healthCheckTimer = undefined;
        }
    }

    private async performHealthCheck(): Promise<void> {
        if (this.destroyed || !this.connected) return;

        const now = Date.now();
        const silenceTimeout = this.manager.options.playerHealth?.silenceTimeout ?? 120000;
        const maxStuckCount = this.manager.options.playerHealth?.maxStuckCount ?? 3;
        const maxSilentCount = this.manager.options.playerHealth?.maxSilentCount ?? 2;

        if (this.playing && !this.paused && this.current) {
            const currentPosition = this.current.position ?? 0;
            const positionDelta = Math.abs(currentPosition - this.lastPosition);
            const timeDelta = now - this.lastPositionTime;

            if (positionDelta < 1000 && timeDelta > 30000 && !this.current.getInfo().isStream) {
                this.stuckDetectionCount++;
                this.manager.emit("debug", `NyxLink > Player#healthCheck >> Player ${this.guildId} appears stuck. Position: ${currentPosition}, Delta: ${positionDelta}, Stuck count: ${this.stuckDetectionCount}/${maxStuckCount}`);

                if (this.stuckDetectionCount >= maxStuckCount && this.manager.options.playerHealth?.autoRecover !== false) {
                    this.manager.emit("debug", `NyxLink > Player#healthCheck >> Player ${this.guildId} stuck for too long, attempting recovery.`);
                    await this.recoverFromStuck();
                    this.stuckDetectionCount = 0;
                    return;
                }
            } else {
                if (this.stuckDetectionCount > 0) {
                    this.manager.emit("debug", `NyxLink > Player#healthCheck >> Player ${this.guildId} position advanced (Delta: ${positionDelta}). Resetting stuck count.`);
                }
                this.stuckDetectionCount = 0;
            }

            const activityDelta = now - this.lastActivityTime;
            if (activityDelta > silenceTimeout) {
                this.silentDetectionCount++;
                this.manager.emit("debug", `NyxLink > Player#healthCheck >> Player ${this.guildId} silent for ${Math.round(activityDelta / 1000)}s. Silent count: ${this.silentDetectionCount}/${maxSilentCount}`);

                if (this.silentDetectionCount >= maxSilentCount && this.manager.options.playerHealth?.autoRecover !== false) {
                    this.manager.emit("debug", `NyxLink > Player#healthCheck >> Player ${this.guildId} silent for too long, attempting soft restart.`);
                    await this.softRestart("Silent player detected");
                    this.silentDetectionCount = 0;
                    return;
                }
            } else {
                this.silentDetectionCount = 0;
            }

            if (positionDelta >= 1000) {
                this.lastPosition = currentPosition;
                this.lastPositionTime = now;
            }
        } else {
            this.lastPosition = this.current?.position ?? 0;
            this.lastPositionTime = now;
            this.stuckDetectionCount = 0;
            this.silentDetectionCount = 0;
        }
    }

    private async recoverFromStuck(): Promise<void> {
        if (this.destroyed) return;
        let ticket = playbackGuard(this).ticket;

        this.manager.emit("playerRecoveryStarted", this);

        try {
            if (this.current && this.current.getInfo().isSeekable) {
                const seekPos = Math.max(0, (this.current.position ?? 0) + 2000);
                this.manager.emit("debug", `NyxLink > Player#recoverFromStuck >> Seeking forward 2s for player ${this.guildId}.`);
                await this.seek(seekPos);
            } else {
                const restoring = this.softRestart("Stuck player recovery");
                ticket = playbackGuard(this).ticket;
                if (!await restoring) {
                    throw new Error("Soft restart did not restore playback");
                }
            }
            if (this.destroyed || !playbackGuard(this).isCurrent(ticket)) return;
            this.manager.emit("playerRecoverySuccess", this);
        } catch (error) {
            this.manager.emit("debug", `NyxLink > Player#recoverFromStuck >> Recovery failed: ${(error as Error).message}`);
            this.manager.emit("playerRecoveryFailed", this);
        }
    }

    public async softRestart(reason: string): Promise<boolean> {
        if (this.destroyed) return false;

        this.manager.emit("debug", `NyxLink > Player#softRestart >> Soft restart triggered for player ${this.guildId}. Reason: ${reason}`);

        const currentTrack = this.current;
        const currentPosition = currentTrack?.position ?? 0;
        const wasPaused = this.paused;

        if (!currentTrack) {
            this.manager.emit("debug", `NyxLink > Player#softRestart >> No current track, skipping soft restart for player ${this.guildId}.`);
            return false;
        }

        const audioSelection = playbackAttempt(this).audioSelection(currentTrack.encoded) ?? { id: this.audioTrackId };
        try {
            const stopping = this.stop();
            const ticket = playbackGuard(this).ticket;
            await stopping;
            if (this.destroyed || !playbackGuard(this).isCurrent(ticket)) return false;

            await new Promise(resolve => setTimeout(resolve, 500));
            if (this.destroyed || !playbackGuard(this).isCurrent(ticket)) return false;

            if (this.voice.sessionId && this.voice.token && this.voice.endpoint) {
                const voicePayload: any = {
                    sessionId: this.voice.sessionId,
                    token: this.voice.token,
                    endpoint: this.voice.endpoint
                };
                if (this.node.isNodeLink) {
                    voicePayload.channelId = this.voiceChannelId;
                }
                await this.updatePlayer({ voice: voicePayload }, true);
            }

            if (this.destroyed || !playbackGuard(this).isCurrent(ticket)) return false;
            const restored = await this.commands.enqueue(() => this.playNext({
                track: currentTrack,
                position: currentPosition,
                noReplace: false
            }, ticket, undefined, undefined, false, audioSelection));
            if (!restored) return false;
            if (this.destroyed || !playbackGuard(this).isCurrent(ticket)) return false;

            if (wasPaused) {
                await this.pause();
            }
            if (this.destroyed || !playbackGuard(this).isCurrent(ticket)) return false;

            this.stuckDetectionCount = 0;
            this.silentDetectionCount = 0;
            this.lastPosition = currentPosition;
            this.lastPositionTime = Date.now();
            this.updateActivity();

            this.manager.emit("debug", `NyxLink > Player#softRestart >> Soft restart completed for player ${this.guildId}.`);
            return true;
        } catch (error) {
            this.manager.emit("debug", `NyxLink > Player#softRestart >> Soft restart failed: ${(error as Error).message}`);
            return false;
        }
    }

    public updateActivity(): void {
        this.lastActivityTime = Date.now();
    }

    public set(key: string, value: unknown): this {
        this.data[key] = value;
        return this;
    }

    public get<T>(key: string): T | undefined {
        return this.data[key] as T;
    }

    public updateData<T>(path?: string, data?: T): Promise<void> {
        // Old references must not recreate or overwrite a successor's record.
        const registered = this.manager.players.get(this.guildId);
        if (this.destroyed || (registered && registered !== this)) return Promise.resolve();
        const dbPath = `players.${this.guildId}${path ? `.${path}` : ''}`;
        const operation = this.manager.database.set(dbPath, data);
        // Background writes report failures; callers that await still receive rejection.
        void operation.catch(error => this.manager.emit('debug', `NyxLink > Storage > Write failed for ${dbPath}: ${error.message}`));
        return operation;
    }

    public exportSnapshot(): Promise<PlayerSnapshot> {
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error('Cannot export a destroyed player');
            const record = await this.manager.database.get(`players.${this.guildId}`);
            if (this.destroyed) throw new Error('Cannot export a destroyed player');
            return PlayerSnapshotCodec.capture(this, recordRevision(record));
        });
    }

    private assertNodeLinkFeature(feature: string): void {
        this.node.assertFeature(feature);
    }

    private resolveEncodedTrack(track: Track | string): string {
        if (track instanceof Track) return track.encoded;
        if (typeof track === "string" && track.length > 0) return track;
        throw new Error("Invalid track input. Provide a Track instance or encoded string.");
    }

    private captureAudioContext() {
        const node = this.node, session = node.sessionId, socket = node.socket, backend = node.backend;
        const registered = this.manager.nodes.nodes.get(node.identifier);
        const current = () => !this.destroyed && !this.manager.destroyed && !node.destroyed &&
            this.node === node && node.sessionId === session && node.socket === socket && node.backend === backend &&
            this.manager.nodes.nodes.get(node.identifier) === registered;
        return { node, session, socket, backend, current };
    }

    private async sendPlayerUpdate(payload: NodeLinkExtendedPlayerUpdate, noReplace?: boolean, reservedTrack?: Track, audioSelection?: AudioSelection, filterRevision?: number): Promise<any> {
        const context = this.captureAudioContext();
        const requestedFilterRevision = filterRevision ?? filterIntentRevision(this.filters);
        const operation = payload.nextTrack !== undefined ? 'nextTrack' : 'player update';
        try {
            await this.manager.guildOwnership?.assertCurrent(this.guildId);
        } catch (error) {
            if (!context.current()) throw new PlayerOperationCancelledError(operation);
            throw error;
        }
        if (!context.current()) throw new PlayerOperationCancelledError(operation);
        const finalPayload = this.node.backend
            ? this.node.backend.preparePlayerUpdate(payload, this.voiceChannelId)
            : preparePlayerUpdate(this.node.isNodeLink ? 'nodelink' : 'unknown', payload, this.voiceChannelId);

        const wireNext = finalPayload.nextTrack;
        // A pending or ambiguous write is not proof of a disabled native state.
        if (wireNext !== undefined) this.nativePreloadClearedContext = undefined;
        if (finalPayload.ducking !== undefined) this.nativeDuckingDisabledContext = undefined;
        if (finalPayload.crossfade !== undefined) this.crossfadeAcknowledgement = undefined;
        for (const feature of ['fading', 'loudnessNormalizer', 'ducking'] as const) {
            if (finalPayload[feature] !== undefined) delete this.nativeAudioAcknowledgements[feature];
        }
        if (wireNext?.identifier !== undefined) {
            throw new TypeError('Identifier-only preload is a low-level REST operation; use setNextTrack with a resolved Track');
        }
        const attempts = playbackAttempt(this);
        const attempt = typeof finalPayload.track?.encoded === 'string' ? attempts.begin(this.node, { ...finalPayload.track, encoded: finalPayload.track.encoded }, typeof finalPayload.paused === 'boolean', audioSelection) : undefined;
        if (attempt) finalPayload.track = attempt.track;
        const trackedNext = typeof wireNext?.encoded === 'string' ? { ...wireNext, encoded: wireNext.encoded } : wireNext === null ? null : undefined;
        const preload = trackedNext !== undefined ? attempts.preload(this.node, trackedNext) : undefined;
        if (preload) finalPayload.nextTrack = preload.track;
        const previousReservation = this.queuePreload;
        const reservation = reservedTrack ? { track: reservedTrack, node: this.node, session: this.node.sessionId,
            socket: this.node.socket, backend: this.node.backend } : undefined;
        if (preload) this.queuePreload = reservation;
        let acknowledged = false;
        try {
            if (finalPayload.filters !== undefined) rememberFilterWrite(this, requestedFilterRevision, context.current);
            const response = await this.node.rest.updatePlayer(this.guildId, finalPayload, noReplace);
            if (!context.current()) throw new PlayerOperationCancelledError(operation);
            if (response == null) throw new Error("Backend did not acknowledge player update");
            acknowledged = true;
            if (attempt && !attempt.accepted(response)) throw new Error("Backend did not accept the requested track");
            if (finalPayload.crossfade !== undefined) {
                this.crossfadeAcknowledgement = { config: normalizeCrossfade(finalPayload.crossfade), current: context.current };
            }
            if (finalPayload.fading !== undefined) this.nativeAudioAcknowledgements.fading = { value: normalizeNodeLinkFading(finalPayload.fading), current: context.current };
            if (finalPayload.loudnessNormalizer !== undefined) this.nativeAudioAcknowledgements.loudnessNormalizer = { value: finalPayload.loudnessNormalizer, current: context.current };
            if (finalPayload.ducking !== undefined) {
                this.nativeAudioAcknowledgements.ducking = { value: finalPayload.ducking, current: context.current };
                this.ducking = finalPayload.ducking;
                if (finalPayload.ducking === false) this.nativeDuckingDisabledContext = context;
            }
            if (preload && !this.destroyed) {
                if (trackedNext === null) {
                    this.nativePreloadClearedContext = context;
                    this.preloadRequiresClear = false;
                    this.nextTrack = undefined;
                    this.nextTrackContext = undefined;
                } else if (preload.pending() && trackedNext) {
                    this.nextTrack = structuredClone(trackedNext);
                    this.nextTrackContext = context;
                }
            }
            return response;
        } catch (error) {
            attempt?.rollback();
            if (preload && !context.current()) {
                // An acknowledgement (or failure) from a detached session cannot
                // restore its old reservation into the replacement session.
                if (this.queuePreload === reservation) {
                    this.queuePreload = undefined;
                    this.nextTrack = undefined;
                    this.nextTrackContext = undefined;
                    attempts.preload(context.node, null);
                }
            } else if (!acknowledged) {
                const restoreReservation = preload && this.queuePreload === reservation && (!reservation || preload.pending());
                preload?.rollback();
                if (restoreReservation) this.queuePreload = previousReservation;
            }
            // The REST layer can reject stale transport results before returning
            // an acknowledgement. Keep the same cancellation contract either way.
            if (!context.current()) throw new PlayerOperationCancelledError(operation);
            throw error;
        }
    }

    /** Sends a raw updatePlayer payload with NodeLink extras applied when supported. */
    public updatePlayer(payload: PlayerUpdatePayload, noReplace?: boolean): Promise<any>;
    public updatePlayer(payload: NodeLinkExtendedPlayerUpdate, noReplace?: boolean): Promise<any>;
    public async updatePlayer(payload: NodeLinkExtendedPlayerUpdate, noReplace?: boolean): Promise<any> {
        const revision = payload.filters !== undefined ? filterRequestRevision(payload, this.filters) : undefined;
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error("Cannot update a destroyed player");
            const explicitCrossfade = payload.crossfade !== undefined;
            const explicitNative = (['fading', 'loudnessNormalizer', 'ducking'] as const).filter(feature => payload[feature] !== undefined);
            const response = await this.sendPlayerUpdate(payload, noReplace, undefined, undefined, revision);
            const acknowledgement = this.crossfadeAcknowledgement;
            if (explicitCrossfade && acknowledgement?.current()) this.rememberCrossfade(acknowledgement.config);
            for (const feature of explicitNative) this.rememberNativeAudio(feature);
            return response;
        });
    }

    /** Voice credentials complete connect(), which playback may already be awaiting. */
    public async updateVoice(voice: PlayerVoiceUpdate): Promise<any> {
        if (this.destroyed) throw new Error("Cannot update voice on a destroyed player");
        return this.sendPlayerUpdate({ voice }, true);
    }

    public async connect({ selfDeaf, selfMute }: { selfDeaf?: boolean; selfMute?: boolean } = {}): Promise<this> {
        await this.manager.guildOwnership?.assertCurrent(this.guildId);
        this.node.cancelVoiceReconnect?.(this);
        const connectStack = new Error().stack?.split("\n").slice(2, 8).join("\n");
        this.manager.emit("debug", `NyxLink > Player#connect -> Connect requested for guild ${this.guildId}. Stack: ${connectStack || "unavailable"}`);
        this.set("userInitiatedConnect", true);
        if (selfDeaf !== undefined) this.set("selfDeaf", selfDeaf);
        if (selfMute !== undefined) this.set("selfMute", selfMute);
        await this.voice.connect({ selfDeaf: this.get("selfDeaf") ?? true, selfMute: this.get("selfMute") ?? false });
        return this;
    }

    public async disconnect(): Promise<this> {
        this.node.cancelVoiceReconnect?.(this);
        const disconnectStack = new Error().stack?.split("\n").slice(2, 8).join("\n");
        this.manager.emit("debug", `NyxLink > Player#disconnect -> Disconnect requested for guild ${this.guildId}. Stack: ${disconnectStack || "unavailable"}`);
        this.set("userInitiatedConnect", false);
        await this.voice.disconnect();
        return this;
    }

    public async play(options: { track?: Track; encoded?: string, requester?: any, position?: number, noReplace?: boolean, audioTrackId?: string } | Track = {}): Promise<boolean> {
        const ticket = playbackGuard(this).invalidate();
        this.pendingPlayTicket = ticket;
        return this.commands.enqueue(async () => {
            const played = await observeOperation(this.manager, 'nyxlink.player.play', () => this.playNext(options, ticket), result => result ? 'success' : 'resolved');
            if (played) this.lastSuccessfulExplicitPlayTicket = ticket;
            return played;
        }).finally(() => {
            if (this.pendingPlayTicket === ticket) this.pendingPlayTicket = undefined;
        });
    }

    /** @internal Automatic playback retains the intent that resolved its recommendations. */
    public async playAutoPlay(track: Track, ticket: number, automaticTicket: number): Promise<boolean> {
        return this.commands.enqueue(async () => {
            // A user may enqueue music after autoplay chooses a candidate but
            // before its command runs. Never insert an automatic track ahead of it.
            if (this.queue.size > 0) return false;
            let automaticTrackQueued = false;
            const markAutomaticQueue = (queued: boolean) => { automaticTrackQueued = queued; };
            try {
                return await observeOperation(this.manager, 'nyxlink.autoplay', () => this.playNext({ track }, ticket,
                    () => this.autoPlay && playbackGuard(this).isAutoCurrent(automaticTicket) &&
                        (automaticTrackQueued
                            ? this.queue.size === 1 && this.queue.first === track
                            : this.queue.size === 0),
                    markAutomaticQueue), result => result ? 'success' : 'resolved');
            } finally {
                // Remove only an insertion owned by this automatic attempt.
                // Once shifted for playback, another reference to the same
                // Track could have been manually queued and must be preserved.
                if (automaticTrackQueued) {
                    const index = this.queue.tracks.indexOf(track);
                    if (index >= 0) this.queue.remove(index);
                }
            }
        });
    }

    private async playNext(options: { track?: Track; encoded?: string, requester?: any, position?: number, noReplace?: boolean, audioTrackId?: string } | Track, ticket: number, allowed = () => true, onInjectedQueueChange?: (queued: boolean) => void, suppressHistory = false, recoverySelection?: AudioSelection, recoveryFilters?: Pick<RestartOptions, 'suspendedFeatures'>): Promise<boolean> {
        try {
            return await this.applyPlayback(options, ticket, allowed, onInjectedQueueChange, suppressHistory, recoverySelection, recoveryFilters);
        } finally {
            playbackAttempt(this).retain(ticket);
        }
    }

    private async applyPlayback(options: { track?: Track; encoded?: string, requester?: any, position?: number, noReplace?: boolean, audioTrackId?: string } | Track, ticket: number, allowed: () => boolean, onInjectedQueueChange?: (queued: boolean) => void, suppressHistory = false, recoverySelection?: AudioSelection, recoveryFilters?: Pick<RestartOptions, 'suspendedFeatures'>): Promise<boolean> {
        const guard = playbackGuard(this);
        if (this.destroyed || !guard.isCurrent(ticket) || !allowed()) return false;
        this.recommendations = [];
        let finalOptions: { track?: Track; encoded?: string, requester?: any, position?: number, noReplace?: boolean, audioTrackId?: string };

        if (options instanceof Track) {
            finalOptions = { track: options };
        } else if ('encoded' in options && 'info' in options) {
            finalOptions = { track: options as any };
        } else {
            finalOptions = options;
        }

        if (finalOptions.audioTrackId !== undefined && !canSendNativeAudio(this.node, 'audioTrackId')) return false;

        this.manager.emit("debug", `NyxLink > Player#play -> Playback requested for guild ${this.guildId}. Explicit track: ${Boolean(finalOptions.track || finalOptions.encoded)}`);

        if (!this.voice.sessionId || !this.voice.endpoint) {
            this.manager.emit("debug", `NyxLink > Player#play >> Voice not ready for guild ${this.guildId}, attempting to connect...`);
            try {
                await this.connect();
            } catch (e) {
                this.manager.emit("debug", `NyxLink > Player#play >> Failed to connect voice: ${e}`);
                return false;
            }
        }

        if (!guard.isCurrent(ticket) || this.destroyed || !allowed()) return false;

        let track = finalOptions.track;
        if (finalOptions.encoded) {
            try {
                const decoded = decodeTrack(finalOptions.encoded);
                track = new Track(decoded, finalOptions.requester, undefined, this.manager.options.trackPartial ?? []);
            } catch (e) {
                this.manager.emit("debug", `NyxLink > Player#play >> Error decoding track for guild ${this.guildId}. Error: ${e}`);
                return false;
            }
        }

        if (track && !(track instanceof Track)) {
            try {
                track = new Track(track as any, finalOptions.requester, undefined, this.manager.options.trackPartial ?? []);
            } catch (e) {
                this.manager.emit("debug", `NyxLink > Player#play >> Invalid track object for guild ${this.guildId}. Error: ${e}`);
                return false;
            }
        }

        if (track) {
            this.queue.unshiftForPlayback(track);
            onInjectedQueueChange?.(true);
            this.manager.emit("debug", `NyxLink > Player#play >> Added track "${track.title}" to front of queue for guild ${this.guildId}`);
        }

        if (this.queue.size === 0) {
            this.manager.emit("debug", `NyxLink > Player#play >> Queue is empty, cannot start playback for guild ${this.guildId}`);
            return false;
        }

        const previousTrack = this.current;
        const queuedTrack = this.queue.first;
        let nextTrack = queuedTrack;

        if (!queuedTrack || !nextTrack || !nextTrack.encoded) {
            this.manager.emit("debug", `NyxLink > Player#play >> Invalid track data for guild ${this.guildId}.`);
            return false;
        }

        // Resolve and normalize before consuming a queue entry. Plugins can
        // return malformed track data or throw in custom property getters;
        // neither failure may remove the user's pending song.
        let selectedPlaybackTrack: Track;
        try {
            nextTrack = await TrackResolver.resolve(nextTrack, this.node, undefined, guard.signal);
            selectedPlaybackTrack = nextTrack instanceof Track ? nextTrack :
                new Track(nextTrack, undefined, undefined, this.manager.options.trackPartial ?? []);
        } catch (error) {
            this.manager.emit('debug', `NyxLink > TrackResolver > ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
        if (this.destroyed || !guard.isCurrent(ticket) || !allowed() || this.queue.first !== queuedTrack) return false;
        this.queue.shift();
        onInjectedQueueChange?.(false);

        const oldTrackTitle = this.current?.title ?? "null";
        const previousSnapshot = serializeActiveTrack(this);
        const positionBeforePlayback = selectedPlaybackTrack.position;
        this.current = selectedPlaybackTrack;
        this.current.position = finalOptions.position || 0;
        this.updateData("current", TrackCodec.serialize(this.current));
        this.manager.emit("debug", `NyxLink > Player#play >> Player state changed: current track: ${oldTrackTitle} -> ${this.current.title}`);

        const oldPlaying = this.playing;
        const oldPaused = this.paused;
        this.playing = true;
        this.paused = false;
        this.updateData("playing", this.playing);
        this.updateData("paused", this.paused);

        const audioTrackId = recoverySelection ? recoverySelection.id : finalOptions.audioTrackId ?? this.audioTrackId;
        const payload: any = {
            track: {
                encoded: this.current.encoded,
                userData: this.current.userData
            },
            position: finalOptions.position || this.current.position,
            volume: this.volume
        };

        projectAdvancedAudio(payload, this.node, {
            audioTrackId, fading: this.fading, crossfade: this.crossfade,
            loudnessNormalizer: this.loudnessNormalizer, ducking: this.ducking,
            nextTrack: this.queuePreload ? null : this.getNextTrack()
        });

        try {
            this.manager.emit("playerTriggeredPlay", this, this.current);
            if (!guard.isCurrent(ticket) || this.destroyed || !allowed()) throw new PlayerOperationCancelledError('play');
            this.manager.emit("debug", `NyxLink > Player#play -> Sending play request to node ${this.node.identifier} for guild ${this.guildId}.`);
            // Ordinary track changes keep the existing backend effects. Queued
            // and deferred idle recovery restore compatible remembered intent in
            // the track PATCH rather than issuing a separate idle filter PATCH.
            const idleRecovery = pendingIdleFilterRecovery(this);
            const idleContext = idleRecovery !== undefined ? this.captureAudioContext() : undefined;
            if (recoveryFilters || idleRecovery !== undefined) {
                if (!allowed() || this.destroyed || !guard.isCurrent(ticket)) throw new PlayerOperationCancelledError('restart');
                payload.filters = this.filters.toPayload({ compatibleOnly: true, suspended: recoveryFilters?.suspendedFeatures });
            }
            const response = await this.sendPlayerUpdate(payload, finalOptions.noReplace ?? this.manager.options.noReplace, undefined, { id: audioTrackId });
            if (response == null) throw new Error("Backend did not acknowledge playback");
            if (!guard.isCurrent(ticket) || this.destroyed) return false;
            if (idleContext?.current()) confirmIdleFilterRecovery(this, idleRecovery);
            this.updateData("current", serializeActiveTrack(this));
            this.manager.emit("debug", `NyxLink > Player#play >> Successfully sent play request for track "${this.current.title}" for guild ${this.guildId}`);
        } catch (e) {
            this.manager.emit("debug", `NyxLink > Player#play >> CRITICAL: Failed to send play request for guild ${this.guildId}. Reverting state. Error: ${(e as Error).message}`);
            this.playing = oldPlaying;
            this.paused = oldPaused;
            // A failed backend acknowledgement must not overwrite the same
            // Track object that callers may still hold or that is requeued.
            selectedPlaybackTrack.position = positionBeforePlayback;
            this.current = previousTrack;
            this.updateData("current", previousSnapshot);
            this.updateData("playing", oldPlaying);
            this.updateData("paused", oldPaused);
            this.queue.unshiftForPlayback(queuedTrack);
            onInjectedQueueChange?.(true);
            return false;
        }

        if (previousTrack && !suppressHistory && !this.get("isBackPlay")) {
            this.previous.push(previousTrack);
            const historyLimit = this.manager.options.queue?.historyLimit ?? this.historySize;
            if (this.previous.length > historyLimit) {
                this.previous.shift();
            }
            this.updateData("previous", this.previous.map(t => TrackCodec.serialize(t)));
            this.manager.emit("debug", `NyxLink > Player#play << Added track "${previousTrack.title}" to history for guild ${this.guildId}. History size: ${this.previous.length}`);
        }
        this.set("isBackPlay", false);

        this.playing = true;
        this.paused = false;

        this.manager.emit("debug", `NyxLink > Player#play >> Player state changed: playing: ${oldPlaying} -> ${this.playing}, paused: ${oldPaused} -> ${this.paused}`);


        this.node.updateRecommendations(this).catch(() => {});
        this.requestQueuePreload();

        return true;
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async addMix(track: Track | string, options?: MixCreateOptions): Promise<MixLayerCreated | null> {
        this.assertNodeLinkFeature("mix:add");
        const encoded = this.resolveEncodedTrack(track);
        const body = mixCreateBody({
            track: { encoded, userData: options?.userData },
            volume: options?.volume
        });
        return this.mixCommand('mix:add', async (node, assertActive, signal) => {
            // A Track may carry a foreign backend encoding or be metadata-only.
            // Raw encoded strings deliberately retain their low-level semantics.
            const assertSourceAllowed = (candidate: Track) => {
                if (isDisabledSource(candidate.getInfo().sourceName, this.manager.options.sources?.disabledSources)) {
                    throw new Error('Mix track uses a disabled track source');
                }
            };
            if (track instanceof Track) assertSourceAllowed(track);
            const resolved = track instanceof Track ? await TrackResolver.resolve(track, node, undefined, signal) : undefined;
            assertActive();
            if (resolved) assertSourceAllowed(resolved);
            const result = await node.rest.addMixLayer(this.guildId, resolved ? {
                ...body, track: { ...body.track, encoded: resolved.encoded }
            } : body);
            if (result !== null) validateMixCreated(result);
            return result;
        }, async (node, created) => {
            // Never retry a POST or guess an ID. Compensate a known creation
            // only on the same live session, and before the next queued command.
            if (created) await node.rest.removeMixLayer(this.guildId, created.id);
        });
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async getMixes(): Promise<MixLayersResponse | null> {
        this.assertNodeLinkFeature("mix:list");
        return this.mixCommand('mix:list', async node => {
            const result = await node.rest.getMixLayers(this.guildId);
            if (result !== null) validateMixLayers(result);
            return result;
        });
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async updateMixVolume(mixId: string, volume: number): Promise<this> {
        this.assertNodeLinkFeature("mix:update");
        await this.mixCommand('mix:update', node => node.rest.updateMixLayerVolume(this.guildId, mixId, volume));
        return this;
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async removeMix(mixId: string): Promise<this> {
        this.assertNodeLinkFeature("mix:remove");
        await this.mixCommand('mix:remove', node => node.rest.removeMixLayer(this.guildId, mixId));
        return this;
    }

    private mixCommand<T>(operation: string,
        execute: (node: Node, assertActive: () => void, signal: AbortSignal) => Promise<T>,
        compensate?: (node: Node, result: T) => Promise<void>): Promise<T> {
        const node = this.node, session = node.sessionId, socket = node.socket, backend = node.backend;
        const registered = this.manager.nodes.nodes.get(node.identifier);
        const guard = playbackGuard(this), ticket = guard.ticket, signal = guard.signal;
        const sameSession = () => !this.destroyed && !this.manager.destroyed && !node.destroyed && node.connected &&
            this.node === node && node.sessionId === session && node.socket === socket && node.backend === backend &&
            this.manager.nodes.nodes.get(node.identifier) === registered;
        const active = () => sameSession() && guard.isCurrent(ticket);
        const assertActive = () => {
            if (!active()) throw new PlayerOperationCancelledError(operation);
        };
        return this.commands.enqueue(async () => {
            assertActive();
            let result: T;
            try { result = await execute(node, assertActive, signal); }
            catch (error) {
                assertActive();
                throw error;
            }
            if (!active()) {
                if (compensate && sameSession()) {
                    try { await compensate(node, result); }
                    catch {
                        // Cleanup is best effort; do not expose an unconfirmed layer as a success.
                        try { this.manager.emit('debug', 'NyxLink > Mixer > Cancelled layer cleanup was not acknowledged'); }
                        catch { /* observers cannot change cancellation */ }
                    }
                }
                throw new PlayerOperationCancelledError(operation);
            }
            return result;
        });
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async subscribeLyrics(options?: { skipTrackSource?: boolean }): Promise<this> {
        this.assertNodeLinkFeature("lyrics:subscribe");
        await this.node.rest.subscribeLyrics(this.guildId, options?.skipTrackSource);
        return this;
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async unsubscribeLyrics(): Promise<this> {
        this.assertNodeLinkFeature("lyrics:unsubscribe");
        await this.node.rest.unsubscribeLyrics(this.guildId);
        return this;
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async loadChapters(encodedTrack?: string): Promise<NodeLinkResponse<IChapter[]> | null> {
        this.assertNodeLinkFeature("chapters");
        const target = encodedTrack ?? this.current?.encoded;
        if (!target) {
            throw new Error("loadChapters requires an encoded track or an active player track.");
        }
        return this.node.rest.loadChapters(target);
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async loadMeaning(encodedTrack?: string, lang?: string): Promise<NodeLinkResponse<IMeaningResponse | Record<string, any>> | null> {
        this.assertNodeLinkFeature("meaning");
        const target = encodedTrack ?? this.current?.encoded;
        if (!target) {
            throw new Error("loadMeaning requires an encoded track or an active player track.");
        }
        return this.node.rest.loadMeaning(target, lang);
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async getLoadDirectStream(options?: { volume?: number; position?: number; filters?: IFilters | Record<string, any> }): Promise<{ stream: NodeJS.ReadableStream; headers: Record<string, any> }> {
        this.assertNodeLinkFeature("loadstream");
        const target = this.current?.encoded;
        if (!target) {
            throw new Error("getLoadDirectStream requires an active player track.");
        }
        return this.node.loadDirectStream(target, options?.volume, options?.position, options?.filters);
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async getDirectStream(itag?: number | null): Promise<any | null> {
        this.assertNodeLinkFeature("trackstream");
        const target = this.current?.encoded;
        if (!target) {
            throw new Error("getDirectStream requires an active player track.");
        }
        return this.node.getDirectStream(target, itag);
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public setFading(fading: IFadingOptions): Promise<this>;
    public setFading(fading: NodeLinkFadingOptions): Promise<this>;
    public async setFading(fading: NodeLinkFadingOptions): Promise<this> {
        const config = normalizeNodeLinkFading(fading);
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error("Cannot update a destroyed player");
            this.assertNodeLinkFeature("fading");
            const context = this.captureAudioContext();
            await this.sendPlayerUpdate({ fading: config });
            if (!context.current()) throw new PlayerOperationCancelledError('fading');
            this.rememberNativeAudio('fading');
            return this;
        });
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async clearFading(): Promise<this> {
        return this.setFading({ enabled: false });
    }

    /** Local acknowledgement evidence only; automatic maintenance must also read remote state. */
    public canRebalanceNodeLinkAudio(): boolean {
        try { return this.canRebalanceNodeLinkControls() && Object.keys(this.filters.toPayload()).length === 0; }
        catch { return false; }
    }

    private canRebalanceNodeLinkControls(): boolean {
        return this.node.backend?.kind === 'nodelink' && disabledNodeLinkFading(this.fading) &&
                this.crossfade?.enabled === false && this.loudnessNormalizer === false &&
                this.getNativeAudioApplicationStatus('fading') === 'acknowledged' &&
                this.getCrossfadeApplicationStatus() === 'acknowledged' &&
                this.getNativeAudioApplicationStatus('loudnessNormalizer') === 'acknowledged' &&
                this.ducking === false && this.nativeDuckingDisabledContext?.current() === true &&
                this.nativePreloadClearedContext?.current() === true &&
                !this.nextTrack && !this.queuePreload && !this.preloadOptions?.enabled && !this.preloadJob &&
                this.audioTrackId === undefined && !playbackAttempt(this).audioSelection(this.current?.encoded ?? '')?.id;
    }

    /** Conservative local portability gate for discretionary cross-backend maintenance. */
    public canRebalancePortableAudio(): boolean;
    public canRebalancePortableAudio(allowPortableFilters: boolean): boolean;
    public canRebalancePortableAudio(allowPortableFilters = false): boolean {
        try {
            const filters = this.filters.toPayload();
            const portableFilters = allowPortableFilters ? readPortableFilterState(filters) !== undefined : Object.keys(filters).length === 0;
            if (this.node.backend?.kind === 'nodelink') return this.canRebalanceNodeLinkControls() && portableFilters &&
                (this.endTime === undefined || this.endTime === 0);
            return this.node.backend?.kind === 'lavalink' &&
                (this.fading === undefined || disabledNodeLinkFading(this.fading)) &&
                (this.crossfade === undefined || this.crossfade.enabled === false) &&
                this.loudnessNormalizer !== true && this.ducking !== true &&
                !this.nextTrack && !this.queuePreload && !this.preloadOptions?.enabled && !this.preloadJob &&
                this.audioTrackId === undefined && !playbackAttempt(this).audioSelection(this.current?.encoded ?? '')?.id &&
                (this.endTime === undefined || this.endTime === 0) && portableFilters;
        } catch { return false; }
    }

    /** Remembered request, including intent suspended during cross-backend recovery. */
    public getCrossfade(): CrossfadeOptions | undefined {
        return this.crossfade ? { ...this.crossfade } : undefined;
    }

    /** Configuration eligibility, not proof of an audible transition or remote DSP state. */
    public getCrossfadeStatus(): 'unavailable' | 'suspended' | 'unknown' | 'disabled' | 'configured' {
        const enabled = this.crossfade?.enabled === true;
        const backend = this.node.backend;
        if (backend?.kind === 'lavalink' || backend?.featureStatus('crossfade') === 'unavailable') return enabled ? 'suspended' : 'unavailable';
        if (!backend || backend.kind !== 'nodelink' || !this.node.isNodeLink || !this.node.connected ||
            this.destroyed || this.manager.destroyed || this.node.destroyed) return enabled ? 'suspended' : 'unknown';
        return enabled ? 'configured' : 'disabled';
    }

    /** Application evidence is scoped to the acknowledged session, not audible DSP health. */
    public getCrossfadeApplicationStatus(): 'unconfigured' | 'suspended' | 'unconfirmed' | 'acknowledged' {
        const config = this.crossfade, node = this.node;
        if (!config) return 'unconfigured';
        if (node.backend?.kind === 'lavalink' || node.backend?.featureStatus('crossfade') === 'unavailable') return 'suspended';
        const ack = this.crossfadeAcknowledgement;
        if (!node.connected || !canSendNativeAudio(node, 'crossfade') || !ack?.current()) return 'unconfirmed';
        const applied = ack.config;
        if (applied.enabled !== config.enabled || applied.duration !== config.duration ||
            applied.curve !== config.curve || applied.mode !== config.mode ||
            applied.minBufferMs !== config.minBufferMs || applied.bufferMs !== config.bufferMs) return 'unconfirmed';
        return 'acknowledged';
    }

    /** All remembered native preferences, detached from the current server and active track. */
    public getNativeAudioPreferences(): Pick<IPlayerConfig, 'fading' | 'crossfade' | 'loudnessNormalizer' | 'ducking' | 'audioTrackId' | 'queuePreload'> {
        return {
            ...normalizeNativeAudioPreferences({ fading: this.fading, loudnessNormalizer: this.loudnessNormalizer, ducking: this.ducking, audioTrackId: this.audioTrackId }),
            ...(this.crossfade !== undefined ? { crossfade: this.getCrossfade() } : {}),
            ...(this.preloadOptions !== undefined ? { queuePreload: this.getQueuePreloadOptions() } : {}),
        };
    }

    /** Current-session acknowledgement of a native control; not proof of an audible effect. */
    public getNativeAudioApplicationStatus(feature: 'fading' | 'crossfade' | 'loudnessNormalizer' | 'ducking'): 'unconfigured' | 'suspended' | 'unconfirmed' | 'acknowledged' {
        if (feature === 'crossfade') return this.getCrossfadeApplicationStatus();
        if (feature !== 'fading' && feature !== 'loudnessNormalizer' && feature !== 'ducking') throw new TypeError('Invalid native audio control');
        const remembered = this[feature], node = this.node;
        if (remembered === undefined) return 'unconfigured';
        if (node.backend?.kind === 'lavalink' || node.backend?.featureStatus(feature) === 'unavailable') return 'suspended';
        const ack = this.nativeAudioAcknowledgements[feature];
        return node.connected && canSendNativeAudio(node, feature) && ack?.current() && isDeepStrictEqual(remembered, ack.value)
            ? 'acknowledged' : 'unconfirmed';
    }

    /** One bounded read-only comparison; never returns raw voice or native runtime data. */
    public async inspectNativeAudioState(): Promise<NativeAudioReconciliation> {
        const context = this.captureAudioContext(), { node } = context;
        const preferences = this.getNativeAudioPreferences();
        const contract = nativeAudioReadbackContract(node);
        const report = (result: NativeAudioReconciliation['result'], raw?: unknown) =>
            nativeAudioReconciliation(node, preferences, result, raw);
        if (contract !== 'read') return report(contract);
        if (!node.connected || !node.sessionId || this.destroyed || this.manager.destroyed || node.destroyed) return report('unavailable');
        if (this.pendingCommands !== 0) return report('busy');
        const guard = playbackGuard(this), ticket = guard.ticket, revision = playerCommandRevision(this);
        const active = () => context.current() && node.connected && guard.isCurrent(ticket) &&
            this.manager.players.get(this.guildId) === this && this.manager.nodes.nodes.get(node.identifier) === node &&
            this.pendingCommands === 0 && playerCommandRevision(this) === revision &&
            isDeepStrictEqual(preferences, this.getNativeAudioPreferences());
        const assertActive = () => { if (!active()) throw new PlayerOperationCancelledError('native audio readback'); };
        assertActive();
        const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(2000)]);
        try {
            const raw = await awaitWithAbort(node.rest.getPlayer(this.guildId, { signal, timeoutMs: 2000 }), signal);
            assertActive();
            if (raw === null) return report('unavailable');
            validatePlayerRead(raw, this.guildId);
            return report('read', raw);
        } catch (error) {
            assertActive();
            return report(error instanceof ProtocolResponseError ? 'invalid-response' : 'unavailable');
        }
    }

    /** One bounded read for common playback, compatible shared filters and native observations. */
    public async inspectPlaybackState(): Promise<PlaybackStateReconciliation> {
        const context = this.captureAudioContext(), { node } = context;
        const local = capturePlaybackReadback(this), track = this.current;
        const report = (result: PlaybackStateReconciliation['result'], raw?: unknown) => playbackStateReconciliation(node, local, result, raw);
        if (!supportsPlaybackReadback(node)) return report('unverified');
        if (!node.connected || !node.sessionId || this.destroyed || this.manager.destroyed || node.destroyed) return report('unavailable');
        if (this.pendingCommands !== 0) return report('busy');
        const guard = playbackGuard(this), ticket = guard.ticket, revision = playerCommandRevision(this);
        // Active-track positions can legitimately progress during a read; only compare
        // stable paused positions. Every other local preference must remain unchanged.
        const stable = () => {
            const latest = capturePlaybackReadback(this);
            if (!local.paused && latest.track && local.track) latest.track.position = local.track.position;
            return isDeepStrictEqual(local, latest);
        };
        const active = () => context.current() && node.connected && guard.isCurrent(ticket) && this.current === track &&
            this.manager.players.get(this.guildId) === this && this.manager.nodes.nodes.get(node.identifier) === node &&
            this.pendingCommands === 0 && playerCommandRevision(this) === revision && stable();
        const assertActive = () => { if (!active()) throw new PlayerOperationCancelledError('playback state readback'); };
        assertActive();
        const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(2000)]);
        try {
            const raw = await awaitWithAbort(node.rest.getPlayer(this.guildId, { signal, timeoutMs: 2000 }), signal);
            assertActive();
            if (raw === null) return report('unavailable');
            validatePlayerRead(raw, this.guildId);
            return report('read', raw);
        } catch (error) {
            assertActive();
            return report(error instanceof ProtocolResponseError ? 'invalid-response' : 'unavailable');
        }
    }

    /** Explicit, serialized repair of selected verified differences; no seek, track or voice mutation. */
    public async repairPlaybackState(options: PlaybackRepairOptions): Promise<PlaybackRepairReport> {
        const selected = normalizePlaybackRepairOptions(options);
        const empty = (status: PlaybackRepairReport['status']): PlaybackRepairReport => ({ status, fields: repairFields(selected, status === 'cancelled' ? 'cancelled' : 'unknown') });
        if (Object.keys(selected).length === 0) return empty('no-op');
        const context = this.captureAudioContext(), { node } = context;
        if (!supportsPlaybackReadback(node)) return empty('unverified');
        if (!node.connected || !node.sessionId || this.destroyed || this.manager.destroyed || node.destroyed) return empty('unavailable');
        if (this.pendingCommands !== 0) return empty('busy');
        const local = capturePlaybackReadback(this), track = this.current;
        const guard = playbackGuard(this), ticket = guard.ticket, revision = playerCommandRevision(this) + 1;
        return this.commands.enqueue(async () => {
            const stable = () => {
                const latest = capturePlaybackReadback(this);
                if (!local.paused && latest.track && local.track) latest.track.position = local.track.position;
                return isDeepStrictEqual(local, latest);
            };
            const active = () => context.current() && node.connected && guard.isCurrent(ticket) && this.current === track &&
                this.manager.players.get(this.guildId) === this && this.manager.nodes.nodes.get(node.identifier) === node &&
                this.pendingCommands === 1 && playerCommandRevision(this) === revision && stable();
            const observe = async (): Promise<PlaybackStateReconciliation> => {
                const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(2000)]);
                try {
                    const raw = await awaitWithAbort(node.rest.getPlayer(this.guildId, { signal, timeoutMs: 2000 }), signal);
                    if (raw === null) return playbackStateReconciliation(node, local, 'unavailable');
                    validatePlayerRead(raw, this.guildId);
                    return playbackStateReconciliation(node, local, 'read', raw);
                } catch (error) {
                    return playbackStateReconciliation(node, local, error instanceof ProtocolResponseError ? 'invalid-response' : 'unavailable');
                }
            };
            if (!active()) return empty('cancelled');
            const before = await observe();
            if (!active()) return { ...empty('cancelled'), before };
            if (before.result !== 'read') return { ...empty('unavailable'), before };
            const plan = planPlaybackRepair(node, local, before, selected);
            const written = repairPatchFields(plan.patch);
            if (written.length === 0) return {
                status: Object.values(plan.fields).every(value => value === 'matched' || value === 'not-requested') ? 'no-op' : 'blocked',
                fields: plan.fields, before
            };
            let attempted = false;
            const onDispatch = () => {
                attempted = true;
                if (written.includes('loudnessNormalizer')) delete this.nativeAudioAcknowledgements.loudnessNormalizer;
                if (written.includes('fading')) delete this.nativeAudioAcknowledgements.fading;
            };
            const failure = (): PlaybackRepairReport => {
                const fields = { ...plan.fields };
                if (!attempted) for (const key of written) fields[key] = 'cancelled';
                return { status: attempted ? 'indeterminate' : active() ? 'unavailable' : 'cancelled', fields, before };
            };
            if (!active()) return failure();
            try {
                await node.rest.repairPlaybackSettings(this.guildId, plan.patch, {
                    signal: AbortSignal.any([guard.signal, AbortSignal.timeout(2000)]), authorize: active, onDispatch
                });
            } catch { return failure(); }
            if (!active()) return failure();
            const after = await observe();
            if (!active()) return failure();
            const fields = verifyPlaybackRepair(after, written, plan.fields);
            if (fields.loudnessNormalizer === 'confirmed' && typeof local.native.loudnessNormalizer === 'boolean') {
                this.nativeAudioAcknowledgements.loudnessNormalizer = { value: local.native.loudnessNormalizer, current: context.current };
            }
            if (fields.fading === 'confirmed' && local.native.fading !== undefined) {
                this.nativeAudioAcknowledgements.fading = { value: normalizeNodeLinkFading(local.native.fading), current: context.current };
            }
            const completed = Object.values(fields).every(value => value === 'not-requested' || value === 'matched' || value === 'confirmed');
            return { status: completed ? 'confirmed' : written.some(key => fields[key] === 'confirmed') ? 'partial' : 'indeterminate', fields, before, after };
        });
    }

    private rememberNativeAudio(feature: 'fading' | 'loudnessNormalizer' | 'ducking'): void {
        const ack = this.nativeAudioAcknowledgements[feature];
        if (!ack?.current()) return;
        if (feature === 'fading') this.fading = normalizeNodeLinkFading(ack.value);
        else if (typeof ack.value === 'boolean') this[feature] = ack.value;
        void this.updateData(feature, this[feature]);
    }

    private hasAppliedCrossfade(): boolean {
        return this.crossfade?.enabled === true && this.getCrossfadeApplicationStatus() === 'acknowledged';
    }

    private rememberCrossfade(config: CrossfadeOptions): void {
        this.crossfade = { ...config };
        void this.updateData('crossfade', this.crossfade);
        this.requestQueuePreload();
    }

    /** @internal Adopted server sessions do not expose their pending nextTrack. */
    public requireQueuePreloadClear(): void {
        if (this.node.isNodeLink && this.node.backend?.kind !== 'lavalink') this.preloadRequiresClear = true;
    }

    /** Read-only native audio telemetry, fenced to this player and its current playback. */
    public async getAudioTelemetry(): Promise<NodeLinkPlayerTelemetry | undefined> {
        this.assertNodeLinkFeature('player:telemetry');
        const context = this.captureAudioContext();
        const guard = playbackGuard(this), ticket = guard.ticket, track = this.current;
        const active = () => context.current() && guard.isCurrent(ticket) && this.current === track;
        const assertActive = () => { if (!active()) throw new PlayerOperationCancelledError('player:telemetry'); };
        assertActive();
        let result: NodeLinkPlayerTelemetry | undefined;
        try { result = await context.node.rest.getPlayerTelemetry(this.guildId); }
        catch (error) { assertActive(); throw error; }
        assertActive();
        return result;
    }

    public async setCrossfade(options: CrossfadeOptions): Promise<this> {
        const config = normalizeCrossfade(options);
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error("Cannot update a destroyed player");
            this.assertNodeLinkFeature("crossfade");
            const context = this.captureAudioContext();
            await observeOperation(this.manager, 'nyxlink.crossfade', () => this.sendPlayerUpdate({ crossfade: config }));
            if (!context.current()) throw new PlayerOperationCancelledError('crossfade');
            if (!this.destroyed) this.rememberCrossfade(config);
            return this;
        });
    }

    public async clearCrossfade(): Promise<this> {
        return this.setCrossfade({ enabled: false });
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public setNextTrack(track: Track | string, userData?: Record<string, any>): Promise<this>;
    public setNextTrack(track: Track | string, userData: Record<string, any> | undefined, audioTrackId: string | null | undefined): Promise<this>;
    public async setNextTrack(track: Track | string, userData?: Record<string, any>, audioTrackId?: string | null): Promise<this> {
        const encoded = this.resolveEncodedTrack(track);
        const guard = playbackGuard(this), ticket = guard.ticket, signal = guard.signal;
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error("Cannot update a destroyed player");
            this.assertNodeLinkFeature("nextTrack");
            if (audioTrackId !== undefined) this.assertNodeLinkFeature("audioTrackId");
            if (audioTrackId !== undefined && audioTrackId !== null && typeof audioTrackId !== "string") throw new TypeError("Invalid audio track ID");
            const context = this.captureAudioContext();
            const active = () => context.current() && guard.isCurrent(ticket);
            const assertActive = () => { if (!active()) throw new PlayerOperationCancelledError('nextTrack'); };
            assertActive();
            const assertSourceAllowed = (candidate: Track) => {
                if (isDisabledSource(candidate.getInfo().sourceName, this.manager.options.sources?.disabledSources)) {
                    throw new Error('Preload track uses a disabled track source');
                }
            };
            let resolved: Track | undefined;
            if (track instanceof Track) {
                assertSourceAllowed(track);
                try { resolved = await TrackResolver.resolve(track, context.node, undefined, signal); }
                catch (error) { assertActive(); throw error; }
                assertActive();
                assertSourceAllowed(resolved);
            }
            const selection = audioTrackId !== undefined ? audioTrackId : canSendNativeAudio(context.node, 'audioTrackId') ? this.audioTrackId : undefined;
            const nextTrack = { encoded: resolved?.encoded ?? encoded, userData: userData ?? resolved?.userData,
                ...(selection !== undefined ? { audioTrackId: selection } : {}) };
            await this.sendPlayerUpdate({ nextTrack });
            if (!active()) {
                // If the PATCH was acknowledged before a newer intent won, clear
                // the specific pending reservation only in the same live context.
                if (context.current() && this.nextTrack?.encoded === nextTrack.encoded) {
                    try { await this.sendPlayerUpdate({ nextTrack: null }); }
                    catch { /* later stop/play can still reconcile the pending reservation */ }
                }
                throw new PlayerOperationCancelledError('nextTrack');
            }
            return this;
        });
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async clearNextTrack(): Promise<this> {
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error("Cannot update a destroyed player");
            this.assertNodeLinkFeature("nextTrack");
            await this.sendPlayerUpdate({ nextTrack: null });
            return this;
        });
    }

    /** Last acknowledged pending preload; consumed tracks are no longer returned. */
    public getNextTrack(): { encoded: string; userData?: Record<string, unknown>; audioTrackId?: string | null; language?: string | null } | undefined {
        return this.nextTrack && (!this.nextTrackContext || this.nextTrackContext.current()) ? structuredClone(this.nextTrack) : undefined;
    }

    /** Optional queue-aware preparation; enabled explicitly after configuring crossfade. */
    public setQueuePreload(options: QueuePreloadOptions): this {
        const preference = normalizeQueuePreload(options);
        if (this.destroyed || this.manager.destroyed) throw new Error('Cannot configure a destroyed player');
        if (preference.enabled) {
            this.assertNodeLinkFeature('crossfade');
            this.assertNodeLinkFeature('nextTrack');
        }
        this.preloadOptions = preference;
        void this.updateData('queuePreload', preference);
        this.requestQueuePreload();
        return this;
    }

    /** Detached configured preference, absent until explicitly configured or restored. */
    public getQueuePreloadOptions(): Required<QueuePreloadOptions> | undefined {
        return this.preloadOptions ? { ...this.preloadOptions } : undefined;
    }

    /** Detached preference and local scheduler status; reserved is not a remote buffer health check. */
    public getQueuePreloadState(): { enabled: boolean; leadMs: number; status: 'disabled' | 'suspended' | 'unknown' | 'needs-clear' | 'waiting' | 'pending' | 'reserved' } {
        const enabled = this.preloadOptions?.enabled === true;
        const leadMs = this.preloadOptions?.leadMs ?? 35000;
        const node = this.node;
        const reservation = this.queuePreload;
        if (!enabled) return { enabled, leadMs, status: 'disabled' };
        if (queuePreloadUnavailable(node)) return { enabled, leadMs, status: 'suspended' };
        if (!node.isNodeLink || node.backend?.kind !== 'nodelink' || !node.sessionId || !node.connected ||
            node.destroyed || this.destroyed || this.manager.destroyed) return { enabled, leadMs, status: 'unknown' };
        if (this.preloadRequiresClear) return { enabled, leadMs, status: 'needs-clear' };
        if (this.preloadJob) return { enabled, leadMs, status: 'pending' };
        if (reservation && reservation.node === node && reservation.session === node.sessionId &&
            reservation.socket === node.socket && reservation.backend === node.backend &&
            reservation.track === this.queue.first && this.getNextTrack()) return { enabled, leadMs, status: 'reserved' };
        return { enabled, leadMs, status: 'waiting' };
    }

    /** @internal Coalesces queue/position changes into the existing player command queue. */
    public requestQueuePreload(): void {
        if (this.destroyed || this.manager.destroyed || this.preloadRequiresClear) return;
        // Even if intent is disabled during an in-flight PATCH, reconcile its acknowledgment.
        if (!this.preloadJob && !this.queuePreload) {
            if (!this.preloadOptions?.enabled || queuePreloadUnavailable(this.node) || !this.node.isNodeLink ||
                !this.node.connected || this.paused || this.getNextTrack() ||
                !desiredPreload(this, this.preloadOptions, this.hasAppliedCrossfade())) return;
        }
        const guard = playbackGuard(this), ticket = guard.ticket, signal = guard.signal;
        const context = this.captureAudioContext();
        const { node, session, socket, backend } = context;
        const active = () => context.current() && node.connected && guard.isCurrent(ticket);
        const desired = (): Track | undefined => active() && !this.preloadRequiresClear ? desiredPreload(this, this.preloadOptions, this.hasAppliedCrossfade()) : undefined;
        this.preloadScheduler.request(operation => this.commands.enqueue(operation), async () => {
            if (!active() || this.preloadRequiresClear) return;
            const reservation = this.queuePreload;
            if (reservation && (reservation.node !== node || reservation.session !== session ||
                reservation.socket !== socket || reservation.backend !== backend)) {
                this.queuePreload = undefined;
                this.nextTrack = undefined;
                this.nextTrackContext = undefined;
                playbackAttempt(this).preload(node, null);
            }
            if (!node.isNodeLink || queuePreloadUnavailable(node)) return;
            let candidate = desired();
            if (this.queuePreload) {
                if (this.queuePreload.track === candidate) return;
                await this.sendPlayerUpdate({ nextTrack: null });
                candidate = desired();
            }
            if (!candidate || this.paused || this.getNextTrack()) return;
            const current = this.current;
            const resolved = await TrackResolver.resolve(candidate, node, undefined, signal);
            if (this.current !== current || desired() !== candidate || this.paused || this.getNextTrack() ||
                isDisabledSource(resolved.getInfo().sourceName, this.manager.options.sources?.disabledSources)) return;
            const selection = canSendNativeAudio(node, 'audioTrackId') ? this.audioTrackId : undefined;
            await this.sendPlayerUpdate({ nextTrack: { encoded: resolved.encoded, userData: resolved.userData,
                ...(selection !== undefined ? { audioTrackId: selection } : {}) } }, undefined, candidate);
        }, () => {
            this.manager.emit('debug', 'NyxLink > Queue preload request failed');
        }, () => this.requestQueuePreload());
    }

    /** @internal Called only after PlaybackAttempt accepts a preloaded TrackStart. */
    /** @internal Called only after destination ownership and storage are committed. */
    public completeAudioMigration(): boolean {
        const manualPreloadDiscarded = !!this.nextTrack && !this.queuePreload;
        this.nextTrack = undefined;
        this.nextTrackContext = undefined;
        this.queuePreload = undefined;
        playbackAttempt(this).preload(this.node, null);
        this.preloadScheduler.reset();
        this.requestQueuePreload();
        return manualPreloadDiscarded;
    }

    public consumePreloadedTrack(): void {
        const reservation = this.queuePreload;
        this.queuePreload = undefined;
        this.nextTrack = undefined;
        this.nextTrackContext = undefined;
        if (reservation && reservation.node === this.node && reservation.session === this.node.sessionId &&
            reservation.socket === this.node.socket && reservation.backend === this.node.backend) {
            const index = this.queue.tracks.indexOf(reservation.track);
            if (index !== -1) this.queue.remove(index);
        }
        // Both manual and automatic confirmed handoffs finish the preceding
        // playback. Only automatic reservations may consume a queue entry.
        if (this.current) {
            this.previous.push(this.current);
            const limit = this.manager.options.queue?.historyLimit ?? this.historySize;
            if (this.previous.length > limit) this.previous.shift();
            this.updateData('previous', this.previous.map(track => TrackCodec.serialize(track)));
        }
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public setAudioTrackId(audioTrackId?: string): this {
        if (this.destroyed || this.manager.destroyed) throw new Error('Cannot configure a destroyed player');
        const preference = normalizeNativeAudioPreferences({ audioTrackId });
        this.assertNodeLinkFeature("audioTrackId");
        this.audioTrackId = preference.audioTrackId;
        void this.updateData('audioTrackId', this.audioTrackId);
        return this;
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public async setLoudnessNormalizer(enabled: boolean): Promise<this> {
        if (typeof enabled !== 'boolean') throw new TypeError('Invalid loudness normalizer state');
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error("Cannot update a destroyed player");
            this.assertNodeLinkFeature("loudnessNormalizer");
            const context = this.captureAudioContext();
            await this.sendPlayerUpdate({ loudnessNormalizer: enabled });
            if (!context.current()) throw new PlayerOperationCancelledError('loudnessNormalizer');
            this.rememberNativeAudio('loudnessNormalizer');
            return this;
        });
    }

    /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
    public createVoiceReceiver(options?: VoiceReceiverOptions): VoiceReceiver {
        this.assertNodeLinkFeature("voiceReceive");
        return new VoiceReceiver(this.node, this.guildId, options);
    }

    public async pause(): Promise<this> {
        clearActiveRebalanceProgress(this);
        return this.commands.enqueue(() => this.pausePlayback());
    }

    private async pausePlayback(): Promise<this> {
        if (this.destroyed) return this;
        if (this.paused) {
            this.manager.emit("debug", `NyxLink > Player#pause >> Player is already paused for guild ${this.guildId}`);
            return this;
        }

        this.manager.emit("debug", `NyxLink > Player#pause -> Sending pause request to node ${this.node.identifier} for guild ${this.guildId}`);
        this.manager.emit("playerTriggeredPause", this);
        const response = await this.sendPlayerUpdate({ paused: true });
        if (response.paused === false) throw new Error('Backend did not acknowledge pause');

        const oldPaused = this.paused;
        this.paused = true;
        this.updateData("paused", this.paused);
        this.manager.emit("debug", `NyxLink > Player#pause >> Player state changed: paused: ${oldPaused} -> ${this.paused}`);

        this.manager.emit("debug", `NyxLink > Player#pause >> Player paused for guild ${this.guildId}`);
        return this;
    }

    public async resume(options?: { timeout?: number }): Promise<this> {
        clearActiveRebalanceProgress(this);
        const timeout = options?.timeout;
        if (timeout !== undefined && (!Number.isFinite(timeout) || timeout < 0)) throw new TypeError('Resume timeout must be finite and non-negative');
        let expired = false;
        const pending = this.commands.enqueue(() => {
            // A timed-out queued command must not send a later PATCH. Once a
            // PATCH is in flight, its result still determines backend state.
            if (expired) return Promise.reject(new Error('Resume timed out before execution'));
            return this.resumePlayback();
        });
        if (!timeout) return pending;
        let timer: NodeJS.Timeout;
        try {
            return await Promise.race([
                pending,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => { expired = true; reject(new Error("Resume timed out")); }, timeout);
                })
            ]);
        } finally {
            clearTimeout(timer!);
        }
    }

    private async resumePlayback(): Promise<this> {
        if (this.destroyed) return this;
        const now = Date.now();
        const minResumeInterval = this.manager.options.playerHealth?.resumeDebounce ?? 1000;

        if (this.isResumeInProgress) {
            this.manager.emit("debug", `NyxLink > Player#resume >> Resume already in progress for guild ${this.guildId}, skipping.`);
            return this;
        }

        if (!this.paused && now - this.lastResumeAttempt < minResumeInterval) {
            this.manager.emit("debug", `NyxLink > Player#resume >> Resume debounced for guild ${this.guildId} (last attempt ${now - this.lastResumeAttempt}ms ago).`);
            return this;
        }

        this.updateActivity();
        if (!this.paused) {
            this.manager.emit("debug", `NyxLink > Player#resume >> Player is not paused for guild ${this.guildId}`);
            return this;
        }

        this.isResumeInProgress = true;
        this.lastResumeAttempt = now;

        try {
            this.manager.emit("debug", `NyxLink > Player#resume -> Sending resume request to node ${this.node.identifier} for guild ${this.guildId}`);
            this.manager.emit("playerTriggeredResume", this);
            const response = await this.sendPlayerUpdate({ paused: false });
            if (response.paused === true) throw new Error('Backend did not acknowledge resume');

            const oldPaused = this.paused;
            this.paused = false;
            if (this.current) this.playing = true;
            this.updateData("playing", this.playing);
            this.updateData("paused", this.paused);
            this.manager.emit("debug", `NyxLink > Player#resume >> Player state changed: paused: ${oldPaused} -> ${this.paused}`);

            this.manager.emit("debug", `NyxLink > Player#resume >> Player resumed for guild ${this.guildId}`);
        } finally {
            this.isResumeInProgress = false;
        }

        return this;
    }

    public async forward(ms: number): Promise<this> {
        if (!this.current) return this;
        const newPosition = Math.min(this.current.getInfo().length, this.current.getInfo().position + ms);
        return this.seek(newPosition);
    }

    public async rewind(ms: number): Promise<this> {
        if (!this.current) return this;
        const newPosition = Math.max(0, this.current.getInfo().position - ms);
        return this.seek(newPosition);
    }

    public async setVoiceState(state: { channelId?: string; selfMute?: boolean; selfDeaf?: boolean }): Promise<this> {
        if (this.destroyed) throw new Error('Cannot update voice on a destroyed player');
        if (this.voice.state === VoiceConnectionState.CONNECTED) {
            await this.manager.guildOwnership?.assertCurrent(this.guildId);
            if (this.destroyed) throw new Error('Cannot update voice on a destroyed player');
            const channelId = state.channelId ?? this.voiceChannelId;
            validate(channelId, value => typeof value === 'string' && value.length > 0, 'Voice channel ID must be a non-empty string');
            const selfMute = state.selfMute ?? this.get<boolean>('selfMute') ?? false;
            const selfDeaf = state.selfDeaf ?? this.get<boolean>('selfDeaf') ?? true;
            this.manager.send(this.guildId, { op: 4, d: { guild_id: this.guildId, channel_id: channelId, self_mute: selfMute, self_deaf: selfDeaf } });
            this.set('selfMute', selfMute);
            this.set('selfDeaf', selfDeaf);
            // The gateway state update confirms a move and supplies its fresh
            // session. Do not overwrite the previous channel before that event.
            return this;
        }
        if (state.channelId) {
            this.setVoiceChannelId(state.channelId);
        }

        const selfMute = state.selfMute ?? this.get("selfMute");
        const selfDeaf = state.selfDeaf ?? this.get("selfDeaf");

        this.set("selfMute", selfMute);
        this.set("selfDeaf", selfDeaf);

        await this.connect({ selfMute, selfDeaf });
        return this;
    }

    public async toggleMute(): Promise<this> {
        return this.setVoiceState({ selfMute: !this.get("selfMute") });
    }

    public async toggleDeaf(): Promise<this> {
        return this.setVoiceState({ selfDeaf: !this.get("selfDeaf") });
    }

    public async search(query: string, source?: string): Promise<any> {
        return this.manager.search({
            query,
            source,
            node: this.node.identifier
        });
    }

    public async stop(): Promise<this> {
        playbackGuard(this).invalidate();
        return this.commands.enqueue(() => observeOperation(this.manager, 'nyxlink.player.stop', () => this.stopPlayback()));
    }

    private async stopPlayback(): Promise<this> {
        if (this.destroyed) return this;
        this.manager.emit("debug", `NyxLink > Player#stop -> Sending stop request to node ${this.node.identifier} for guild ${this.guildId}`);
        this.manager.emit("playerTriggeredStop", this);

        const response = await this.sendPlayerUpdate({
            track: { encoded: null },
            ...(this.node.isNodeLink && this.nextTrack ? { nextTrack: null } : {})
        });
        if (typeof response.track?.encoded === 'string') throw new Error('Backend did not acknowledge stop');

        const oldPlaying = this.playing;
        const oldPaused = this.paused;
        const oldTrackTitle = this.current?.title ?? "null";
        this.playing = false;
        this.paused = false;
        this.current = null;
        // Wait for the stop state to be persisted before resolving the command.
        // Serialize these writes for adapters where set() rewrites a shared record.
        await this.updateData("playing", false);
        await this.updateData("paused", false);
        await this.updateData("current", null);
        this.manager.emit("debug", `NyxLink > Player#stop >> State changed: playing: ${oldPlaying} -> ${this.playing}, paused: ${oldPaused} -> ${this.paused}`);

        this.manager.emit("debug", `NyxLink > Player#stop >> Player state changed: current: ${oldTrackTitle} -> null`);

        this.manager.emit("debug", `NyxLink > Player#stop >> Player stopped for guild ${this.guildId}`);
        this.manager.emit("playerStop", this);
        return this;
    }

    public async skip(position?: number): Promise<boolean> {
        const oldTrack = this.current;
        if (position !== undefined) {
            if (!Number.isInteger(position) || position < 0 || !this.queue.get(position)) return false;
            const guard = playbackGuard(this);
            const ticket = guard.invalidate();
            return this.commands.enqueue(async () => {
                try {
                    if (this.destroyed || !guard.isCurrent(ticket)) return false;
                    const track = this.queue.get(position);
                    if (!track) return false;
                    this.manager.emit("playerTriggeredSkip", this, this.current, track, position);
                    if (this.destroyed || !guard.isCurrent(ticket) || this.queue.get(position) !== track) return false;
                    // Keep a selected queue entry recoverable until playback is
                    // acknowledged; an unsuccessful positional skip must not
                    // silently change the order of the user's remaining tracks.
                    // Normalize before removing anything: a malformed queue entry
                    // must not be lost if Track construction throws.
                    let playbackTrack: Track;
                    try {
                        playbackTrack = track instanceof Track ? track :
                            new Track(track, undefined, undefined, this.manager.options.trackPartial ?? []);
                    } catch (error) {
                        this.manager.emit("debug", `NyxLink > Player#skip >> Invalid queued track: ${error instanceof Error ? error.name : "unknown"}`);
                        return false;
                    }
                    const selected = this.queue.remove(position);
                    if (!selected) return false;
                    const originalPosition = playbackTrack.position;
                    let injectedTrackQueued = false;
                    let played = false;
                    try {
                        played = await this.playNext({ track: playbackTrack }, ticket, () => true,
                            queued => { injectedTrackQueued = queued; });
                        return played;
                    } finally {
                        if (!played) {
                            playbackTrack.position = originalPosition;
                            // playNext may have requeued its injected track after
                            // a rejected REST response. Remove that insertion
                            // before restoring the original position.
                            if (injectedTrackQueued) {
                                const injectedIndex = this.queue.tracks.indexOf(playbackTrack);
                                if (injectedIndex >= 0) this.queue.remove(injectedIndex);
                            }
                            if (!this.destroyed && !this.manager.destroyed) {
                                this.queue.restoreRemoved(position, selected);
                            }
                        }
                    }
                } finally {
                    playbackAttempt(this).retain(ticket);
                }
            });
        }
        if (!this.queue.size) {
            if (this.autoPlay) {
                if (!this.current) {
                    this.manager.emit("debug", `NyxLink > Player#skip >> Queue is empty and no current track, cannot trigger autoPlay for guild ${this.guildId}`);
                    return false;
                }
                this.manager.emit("debug", `NyxLink > Player#skip >> Queue empty, triggering autoPlay for guild ${this.guildId}`);
                return await this.node.handleAutoPlay(this, this.current);
            }
            this.manager.emit("debug", `NyxLink > Player#skip >> Queue is empty, stopping player for guild ${this.guildId}`);
            await this.stop();
            return true;
        }
        const nextTrack = this.queue.first;
        if (!nextTrack) return false;
        this.manager.emit("playerTriggeredSkip", this, oldTrack, nextTrack, 0);
        this.manager.emit("debug", `NyxLink > Player#skip -> Skipping to next track in queue for guild ${this.guildId}`);
        return await this.play();
    }

    public async seek(position: number): Promise<this> {
        clearActiveRebalanceProgress(this);
        const ticket = playbackGuard(this).ticket;
        const track = this.current;
        const afterPendingPlay = this.pendingPlayTicket === ticket;
        return this.commands.enqueue(() => observeOperation(this.manager, 'nyxlink.player.seek', () => this.seekPlayback(position, ticket, track, afterPendingPlay)));
    }

    private async seekPlayback(position: number, ticket: number, track: Track | null, afterPendingPlay: boolean): Promise<this> {
        if (this.destroyed) return this;
        validate(
            position,
            (v) => typeof v === "number" && Number.isFinite(v) && v >= 0,
            "Player#seek > Position must be a valid number."
        );

        // Reject seeks for stale playback intents, unless this seek was issued
        // immediately after the explicit play which replaces the captured track.
        const guard = playbackGuard(this);
        if (!guard.isCurrent(ticket) ||
            (afterPendingPlay && this.lastSuccessfulExplicitPlayTicket !== ticket) ||
            (!afterPendingPlay && track !== null && this.current !== track)) return this;

        const activeTrack = this.current;
        const context = this.captureAudioContext();
        const active = () => guard.isCurrent(ticket) && context.current() && this.current === activeTrack;
        this.manager.emit("debug", `NyxLink > Player#seek -> Seeking to position ${position}ms for guild ${this.guildId}`);
        this.manager.emit("playerTriggeredSeek", this, position);
        if (!active()) return this;
        let response: any;
        try {
            response = await this.sendPlayerUpdate({ position });
        } catch (error) {
            if (error instanceof PlayerOperationCancelledError && !active()) return this;
            throw error;
        }
        // An HTTP acknowledgement is not proof of audible seeking. Preserve the
        // acknowledged intent only for the same playback and node session.
        if (active() && activeTrack) {
            // An explicit backend position is a stronger observation than
            // the requested target. Partial legacy ACKs retain the intent.
            const observed = response.state?.position;
            const acknowledgedPosition = typeof observed === 'number' && Number.isFinite(observed) && observed >= 0 ? observed : position;
            activeTrack.position = acknowledgedPosition;
            this.set("lastKnownPosition", null);
            this.set("lastState", undefined);
            this.lastPosition = acknowledgedPosition;
            this.lastPositionTime = Date.now();
            this.stuckDetectionCount = 0;
            this.updateActivity();
            // The same background persistence path as WebSocket position updates.
            void this.updateData("current.position", acknowledgedPosition);
        }
        this.manager.emit("debug", `NyxLink > Player#seek >> Sent seek request to node ${this.node.identifier}`);

        return this;
    }

    public setVolume(volume: number): this {
        validate(
            volume,
            (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000,
            "Player#setVolume > Volume must be between 0 and 1000."
        );

        this.optimisticVolumeRevision = ++this.volumeRevision;
        const oldVolume = this.volume;
        this.volume = volume;
        this.manager.emit("playerChangedVolume", this, oldVolume, volume);

        this.manager.emit("debug", `NyxLink > Player#setVolume -> Changing volume from ${oldVolume} to ${volume} for guild ${this.guildId}`);
        void this.commands.enqueue(async () => {
            if (this.destroyed) return;
            await this.sendPlayerUpdate({ volume });
        }).catch(error => {
            this.manager.emit("playerVolumeError", this, error, volume);
            this.manager.emit("debug", `NyxLink > Player#setVolume >> Volume update failed for guild ${this.guildId}: ${error.message}`);
        });
        this.updateData("volume", this.volume);
        this.manager.emit("debug", `NyxLink > Player#setVolume >> Volume updated for guild ${this.guildId}`);

        return this;
    }

    /** Await backend acknowledgement. On failure the last confirmed volume is retained. */
    public async setVolumeAsync(volume: number): Promise<this> {
        validate(volume, v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000,
            "Player#setVolumeAsync > Volume must be between 0 and 1000.");
        const revision = ++this.volumeRevision;
        return this.commands.enqueue(async () => {
            if (this.destroyed) throw new Error("Cannot update volume on a destroyed player");
            const node = this.node, session = node.sessionId, socket = node.socket, backend = node.backend;
            const active = () => !this.destroyed && !this.manager.destroyed && !node.destroyed && node.connected &&
                this.node === node && node.sessionId === session && node.socket === socket && node.backend === backend;
            if (!active()) throw new PlayerOperationCancelledError('volume');
            try {
                const response = await this.sendPlayerUpdate({ volume });
                if (response.volume !== undefined && response.volume !== volume) throw new Error('Backend did not acknowledge volume');
            } catch (error) {
                if (!active()) throw new PlayerOperationCancelledError('volume');
                throw error;
            }
            if (!active()) throw new PlayerOperationCancelledError('volume');
            if (this.optimisticVolumeRevision > revision) return this;
            const oldVolume = this.volume;
            this.volume = volume;
            await this.updateData("volume", volume);
            this.manager.emit("playerChangedVolume", this, oldVolume, volume);
            return this;
        });
    }

    public setLoop(loop: PlayerLoop, count?: number): this {
        if (this.destroyed) return this;
        if (!['off', 'track', 'queue'].includes(loop)) throw new TypeError('Invalid loop mode');
        if (count !== undefined && (!Number.isSafeInteger(count) || count < 0)) throw new TypeError('Loop count must be a non-negative safe integer');
        const oldLoop = this.loop;
        const oldLoopCount = this.loopCount;
        this.loop = count === 0 ? 'off' : loop;
        this.loopCount = this.loop === 'off' ? undefined : count;
        this.updateData("loop", this.loop);
        this.updateData("loopCount", this.loopCount);
        try { this.manager.emit("playerChangedLoop", this, oldLoop, this.loop, oldLoopCount, this.loopCount); }
        catch (error) {
            try { this.manager.emit('debug', `NyxLink > Player#setLoop > Observer failed: ${error instanceof Error ? error.message : String(error)}`); }
            catch { /* observation must not interrupt a repeat transition */ }
        }

        this.manager.emit("debug", `NyxLink > Player#setLoop >> Loop mode changed from "${oldLoop}" to "${loop}"${count ? ` (count: ${count})` : ""} for guild ${this.guildId}`);
        return this;
    }

    public setAutoPlay(autoPlay: boolean): this {
        if (this.destroyed) return this;
        if (!autoPlay) playbackGuard(this).cancelAutoPlay();
        this.autoPlay = autoPlay;
        this.manager.emit("playerAutoPlaySet", this, autoPlay);
        this.updateData("autoPlay", this.autoPlay);
        this.manager.emit("debug", `NyxLink > Player#setAutoPlay >> AutoPlay set to ${autoPlay} for guild ${this.guildId}`);
        return this;
    }

    public setAutoLeave(autoLeave: boolean): this {
        this.autoLeave = autoLeave;
        this.manager.emit("playerAutoLeaveSet", this, autoLeave);
        this.updateData("autoLeave", this.autoLeave);
        this.manager.emit("debug", `NyxLink > Player#setAutoLeave >> AutoLeave set to ${autoLeave} for guild ${this.guildId}`);
        return this;
    }

    public shuffle(): this {
        if (this.queue.size < 2) {
            this.manager.emit("debug", `NyxLink > Player#shuffle >> Queue has less than 2 tracks, cannot shuffle for guild ${this.guildId}`);
            return this;
        }

        const oldQueue = [...this.queue.tracks];
        this.manager.emit("debug", `NyxLink > Player#shuffle -> Shuffling queue with ${this.queue.size} tracks for guild ${this.guildId}`);
        this.queue.shuffle();
        this.manager.emit("playerTriggeredShuffle", this, oldQueue, this.queue.tracks);
        this.manager.emit("debug", `NyxLink > Player#shuffle >> Queue shuffled for guild ${this.guildId}`);
        return this;
    }

    public async destroy(reason?: string): Promise<void> {
        if (this.destructionPromise) return this.destructionPromise;
        if (this.destroyed) {
            return;
        }
        playbackGuard(this).invalidate();
        this.destroyed = true;
        this.node.cancelVoiceReconnect?.(this);
        const ownership = this.manager.guildOwnership;
        const leased = ownership?.localLease(this.guildId);
        const shouldLeave = this.voice.state !== VoiceConnectionState.DISCONNECTED || this.voice.sessionId !== null;
        this.destructionPromise = this.commands.enqueue(() => this.destroyPlayback(reason, !!ownership && shouldLeave))
            .finally(async () => {
                try {
                    if (leased) await ownership?.release(this.guildId, leased);
                } finally {
                    // Reserve the guild until storage cleanup and lease release finish.
                    if (this.manager.players.get(this.guildId) === this) this.manager.players.players.delete(this.guildId);
                    this.manager.emit('playerDestroyed', this, reason);
                }
            });
        // Cancel a queued voice connection before waiting for the command queue.
        // A leased player's gateway leave is deferred until Redis verifies ownership.
        this.voice.destroy(!ownership);
        this.stopHealthCheck();
        return this.destructionPromise;
    }

    private async destroyPlayback(reason?: string, leasedVoiceLeave = false): Promise<void> {

        if (this.resumeDebounceTimer) {
            clearTimeout(this.resumeDebounceTimer);
            this.resumeDebounceTimer = undefined;
        }

        if (!reason) {
            const stack = new Error().stack?.split("\n").slice(2, 8).join("\n");
            this.manager.emit("debug", `NyxLink > Player#destroy >> Destroy called without reason for guild ${this.guildId}. Stack: ${stack || "unavailable"}`);
        }
        const destroyReason = reason ?? "No reason provided";
        this.manager.emit("debug", `NyxLink > Player#destroy -> Destroying player for guild ${this.guildId}. Reason: ${destroyReason}`);

        this.playing = false;
        this.paused = false;
        const owner = !this.manager.guildOwnership ||
            await this.manager.guildOwnership.isCurrent(this.guildId);
        if (owner && leasedVoiceLeave) this.voice.sendTerminalLeave();
        if (owner) try {
            await this.node.rest.destroyPlayer(this.guildId, { timeoutMs: 10000 });
        } catch (e) {
            this.manager.emit("debug", `NyxLink > Player#destroy >> Failed to destroy player on node: ${(e as Error).message}`);
        }

        this.current = null;
        this.previous = [];
        try { this.queue.clear(); }
        catch { /* a queue observer cannot prevent removal of the terminal snapshot */ }
        // A stale process must not erase a successor's stored snapshot.
        if (owner && (!this.manager.guildOwnership ||
            await this.manager.guildOwnership.isCurrent(this.guildId))) {
            await this.manager.database.remove(`players.${this.guildId}`);
        }
        this.manager.emit("debug", `NyxLink > Player#destroy >> Player destroyed for guild ${this.guildId}.`);
    }

    public async restart(options: RestartOptions = {}): Promise<boolean> {
        const guard = playbackGuard(this);
        const ticket = guard.ticket;
        const context = this.captureAudioContext();
        const active = () => context.current() && guard.isCurrent(ticket);
        const run = (operation: () => Promise<boolean>) => options[migrationRestart] ? operation() : this.commands.enqueue(operation);
        if (!active()) return false;
        this.manager.emit("debug", `NyxLink > Player#restart -> Restarting player for guild ${this.guildId}`);
        this.manager.emit("playerResuming", this);
        if (!active()) return false;

        if (!this.voiceChannelId) {
            this.manager.emit("debug", `NyxLink > Player#restart >> Cannot restart player without a voiceChannelId for guild ${this.guildId}`);
            return false;
        }

        try {
            await this.connect();
        } catch (error) {
            this.manager.emit("debug", `NyxLink > Player#restart >> Voice connection failed for guild ${this.guildId}. Error: ${(error as Error).message}`);
            if (!active()) return false;
            if (options.destroyOnFailure !== false) await this.destroy("Failed to establish voice connection on restart.");
            return false;
        }

        if (!active()) return false;

        if (this.current) {
            const lastKnownPosition = this.get<number>("lastKnownPosition");
            const lastState = this.get<{ position: number; connected: boolean }>("lastState");

            const currentLavalinkPos = lastState?.position ?? 0;
            const observed = this.current.position ?? this.current.getInfo().position;
            const validPosition = (value: unknown): value is number =>
                typeof value === 'number' && Number.isFinite(value) && value >= 0;
            // A smaller position (including zero) can be a newer seek, not a regression.
            const resumePosition = validPosition(observed) ? observed :
                options[migrationRestart] ? 0 :
                validPosition(lastKnownPosition) ? lastKnownPosition :
                validPosition(currentLavalinkPos) ? currentLavalinkPos : 0;
            const isAlreadySync = !options[migrationRestart] && lastState?.connected === true &&
                validPosition(currentLavalinkPos) && Math.abs(currentLavalinkPos - resumePosition) < 2000;

            if (isAlreadySync && this.playing) {
                this.manager.emit("debug", `NyxLink > Player#restart >> Player already in sync for guild ${this.guildId}, skipping track restoration. (Resumed: ${this.node.resumed}, Sync: ${isAlreadySync})`);
                if (!active()) return false;
                this.manager.emit("playerResumed", this);
                return active();
            }

            // A migration also uses the captured track position, not stale telemetry.

            this.manager.emit("debug", `NyxLink > Player#restart -> Restoring current track "${this.current.title}" for guild ${this.guildId} at ${resumePosition}ms. AlreadySync: ${isAlreadySync}`);

            const payload: any = {
                track: { encoded: this.current.encoded, userData: this.current.userData },
                volume: this.volume,
                playing: this.playing,
                paused: this.paused
            };

            if (resumePosition > 0 && this.current.getInfo().isSeekable && !isAlreadySync) {
                payload.position = resumePosition;
            }

            const audioSelection = options[migrationAudioSelection] ??
                playbackAttempt(this).audioSelection(this.current.encoded) ?? { id: this.audioTrackId };
            projectAdvancedAudio(payload, this.node, {
                audioTrackId: audioSelection.id, fading: this.fading, crossfade: this.crossfade,
                loudnessNormalizer: this.loudnessNormalizer, ducking: this.ducking,
                // A source-node preload is not a valid reservation on the destination.
                nextTrack: options[migrationRestart] ? undefined : this.queuePreload ? null : this.getNextTrack()
            }, options.suspendedFeatures);

            const restored = await run(async () => {
                if (!active()) return false;
                if (!await this.restoreVoiceForRestart(ticket, active)) return false;
                // Direct filter setters may change intent while voice acknowledgement is pending.
                if (!active()) return false;
                const idleRecovery = pendingIdleFilterRecovery(this);
                payload.filters = this.filters.toPayload({ compatibleOnly: true, suspended: options.suspendedFeatures });
                if (options[migrationFilterCheckpoint]) options[migrationFilterCheckpoint](captureMigrationFilterIntent(this, payload.filters), idleRecovery);
                if (!await this.sendRestartUpdate(payload, active, undefined, audioSelection)) return false;
                if (!options[migrationRestart] && active()) confirmIdleFilterRecovery(this, idleRecovery);
                // Migration persists this atomically with its own owner/rollback boundary.
                if (!options[migrationRestart]) this.updateData('current', serializeActiveTrack(this));
                return active();
            });
            if (!restored) return false;

        } else if (this.queue.size > 0 && options.startQueued !== false) {
            this.manager.emit("debug", `NyxLink > Player#restart -> No current track, playing first from queue for guild ${this.guildId}`);
            if (!await run(async () => {
                if (!await this.restoreVoiceForRestart(ticket, active)) return false;
                return this.playNext({}, ticket, active, undefined, false, undefined, options);
            }).catch(() => false)) return false;
        } else {
            if (options[migrationRestart]) {
                if (!await this.restoreVoiceForRestart(ticket, active)) return false;
                const idleRecovery = pendingIdleFilterRecovery(this);
                const compatibleFilters = this.filters.toPayload({ compatibleOnly: true, suspended: options.suspendedFeatures });
                const payload: NodeLinkExtendedPlayerUpdate = { filters: compatibleFilters, volume: this.volume, paused: this.paused };
                projectAdvancedAudio(payload, this.node, {
                    fading: this.fading, crossfade: this.crossfade, loudnessNormalizer: this.loudnessNormalizer, ducking: this.ducking
                }, options.suspendedFeatures);
                if (options[migrationFilterCheckpoint]) options[migrationFilterCheckpoint](captureMigrationFilterIntent(this, compatibleFilters), idleRecovery);
                if (!await this.sendRestartUpdate(payload, active)) return false;
            } else {
                // No current local track to restore; do not modify a potentially
                // unknown remote player merely because the local queue is idle.
                if (!active()) return false;
                requireIdleFilterRecovery(this);
            }
            this.manager.emit("debug", `NyxLink > Player#restart >> No track to restore; queued playback not started for guild ${this.guildId}`);
            return active();
        }

        if (!active()) return false;
        if (!options[migrationRestart]) {
            this.requestQueuePreload();
            this.manager.emit("playerResumed", this);
        }
        return active();
    }

    private async restoreVoiceForRestart(ticket: number, active: () => boolean): Promise<boolean> {
        if (!active() || !playbackGuard(this).isCurrent(ticket)) return false;
        const { sessionId, token, endpoint } = this.voice;
        if (!sessionId || !token || !endpoint) return false;
        return this.sendRestartUpdate({ voice: { sessionId, token, endpoint, channelId: this.voiceChannelId } },
            () => active() && playbackGuard(this).isCurrent(ticket), true);
    }

    private async sendRestartUpdate(payload: NodeLinkExtendedPlayerUpdate, active: () => boolean,
        noReplace?: boolean, selection?: AudioSelection): Promise<boolean> {
        if (!active()) return false;
        try {
            await this.sendPlayerUpdate(payload, noReplace, undefined, selection);
        } catch (error) {
            if (error instanceof PlayerOperationCancelledError && !active()) return false;
            throw error;
        }
        return active();
    }

    public transferNode(node: Node | string): Promise<boolean>;
    public transferNode(node: Node | string, requireExactTrack: boolean): Promise<boolean>;
    public async transferNode(node: Node | string, requireExactTrack = false): Promise<boolean> {
        const targetNode = typeof node === "string" ? this.manager.nodes.nodes.get(node) : node;
        if (this.destroyed || !targetNode || targetNode.manager !== this.manager || !NodeSelector.matches(targetNode, this.nodeSelection) || targetNode.identifier === this.node.identifier) return false;

        this.node.cancelVoiceReconnect?.(this);
        const ticket = playbackGuard(this).invalidate();
        return this.commands.enqueue(() => migratePlayer(this, targetNode, ticket, requireExactTrack === true));
    }

    public setVoiceChannelId(voiceChannelId: string): this {
        validate(
            voiceChannelId,
            (v) => typeof v === "string" && v.length > 0,
            "Player#setVoiceChannelId > Voice channel ID must be a non-empty string."
        );

        if (this.voiceChannelId === voiceChannelId) {
            this.manager.emit("debug", `NyxLink > Player#setVoiceChannelId >> Voice channel already set to ${voiceChannelId} for guild ${this.guildId}`);
            return this;
        }

        this.node.cancelVoiceReconnect?.(this);
        const oldChannel = this.voiceChannelId;
        this.voiceChannelId = voiceChannelId;
        this.updateData("voiceChannelId", this.voiceChannelId);

        this.manager.emit("debug", `NyxLink > Player#setVoiceChannel >> Voice channel changed from ${oldChannel} to ${voiceChannelId} for guild ${this.guildId}`);
        this.manager.emit("playerVoiceChannelIdSet", this, oldChannel, voiceChannelId);
        return this;
    }

    public setTextChannelId(textChannelId: string): this {
        validate(
            textChannelId,
            (v) => typeof v === "string" && v.length > 0,
            "Player#setTextChannelId > Text channel ID must be a non-empty string."
        );

        if (this.textChannelId === textChannelId) {
            this.manager.emit("debug", `NyxLink > Player#setTextChannelId >> Text channel already set to ${textChannelId} for guild ${this.guildId}`);
            return this;
        }

        const oldChannel = this.textChannelId;
        this.textChannelId = textChannelId;
        this.updateData("textChannelId", this.textChannelId);

        this.manager.emit("debug", `NyxLink > Player#setTextChannel >> Text channel changed from ${oldChannel} to ${textChannelId} for guild ${this.guildId}`);
        this.manager.emit("playerTextChannelIdSet", this, oldChannel, textChannelId);
        return this;
    }

    public async replay(): Promise<boolean> {
        if (!this.current?.encoded || this.destroyed) return false;
        const guard = playbackGuard(this);
        const ticket = guard.invalidate();
        // replay() previously delegated to play(): retain its pending-play
        // semantics so a seek issued immediately afterwards targets the replay.
        this.pendingPlayTicket = ticket;
        return this.commands.enqueue(async () => {
            if (this.destroyed || !guard.isCurrent(ticket)) return false;
            const original = this.current;
            if (!original?.encoded) return false;

            // Replaying must not modify the live Track's position before the
            // backend acknowledges the restart, or append a duplicate history
            // entry for the same song.
            const copy = new Track(original.toJSON(), original.requester, original.origin,
                this.manager.options.trackPartial ?? []);
            let injectedTrackQueued = false;
            try {
                const played = await this.playNext({ track: copy, position: 0 }, ticket, () => true,
                    queued => { injectedTrackQueued = queued; }, true);
                if (played) this.lastSuccessfulExplicitPlayTicket = ticket;
                return played;
            } finally {
                // On an unsuccessful attempt the normal play path may leave
                // its injected Track queued. Never turn replay into a future
                // unsolicited song request.
                if (injectedTrackQueued) {
                    const index = this.queue.tracks.indexOf(copy);
                    if (index >= 0) this.queue.remove(index);
                }
            }
        }).finally(() => {
            if (this.pendingPlayTicket === ticket) this.pendingPlayTicket = undefined;
        });
    }

    public async back(): Promise<boolean> {
        if (this.destroyed || this.previous.length === 0) return false;
        const guard = playbackGuard(this);
        const ticket = guard.invalidate();
        return this.commands.enqueue(async () => {
            if (this.destroyed || !guard.isCurrent(ticket)) return false;
            const lastTrack = this.previous.at(-1);
            if (!lastTrack) return false;
            const outgoing = this.current;
            const priorBackFlag = this.get<boolean>("isBackPlay") ?? false;
            const originalPreviousPosition = lastTrack.position;
            let injectedTrackQueued = false;
            let played = false;
            let committed = false;

            // Do not consume history or change the current track before the
            // backend acknowledges playback. The command queue also prevents
            // two overlapping back() calls from corrupting the same history.
            this.set("isBackPlay", true);
            try {
                played = await this.playNext({ track: lastTrack, position: 0 }, ticket, () => true,
                    queued => { injectedTrackQueued = queued; });
                if (!played || !guard.isCurrent(ticket) || this.destroyed) return false;

                const index = this.previous.lastIndexOf(lastTrack);
                if (index >= 0) {
                    this.previous.splice(index, 1);
                    this.updateData("previous", this.previous.map(track => TrackCodec.serialize(track)));
                }
                if (outgoing) this.queue.unshiftForPlayback(outgoing);
                committed = true;
                this.manager.emit("playerTriggeredBack", this, lastTrack);
                return true;
            } finally {
                // Failed playNext may have requeued its injected track. Remove
                // only that unconsumed insertion; keep the user's queue intact.
                if (injectedTrackQueued) {
                    const index = this.queue.tracks.indexOf(lastTrack);
                    if (index >= 0) this.queue.remove(index);
                }
                if (!committed) {
                    // playNext sets the previous Track's position before REST
                    // acknowledgement. A rejected/stale back must not rewrite
                    // the remaining history entry or leave back mode enabled.
                    lastTrack.position = originalPreviousPosition;
                    this.set("isBackPlay", priorBackFlag);
                }
            }
        });
    }

}
