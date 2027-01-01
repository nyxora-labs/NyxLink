import type { NodeLinkMediaLookup, NodeLinkMediaLookupResult } from '../backends/NodeLinkMediaLookup';
import { isSessionId } from '../backends/SessionPath';
import { captureFilterEventFence, filterEventAllowed } from '../players/FilterEventFence';
import { projectFilterEvent } from '../backends/FilterEventProjection';
import { requireMixId, requireMixVolume } from '../backends/NodeLinkMixContracts';
import { validateTrackResponse, validateStatsResponse } from '../backends/ProtocolValidation';
import { systemLoadPressure } from '../nodes/NodeLoadMetrics';
import { validTrackStuck, validTrackException, validVoiceClose } from '../backends/GatewayFailureContracts';
import { normalizeBackendStats } from '../backends/ReleasedApiContracts';
import { readNodeLinkLyricsEvent } from '../backends/NodeLinkLyricsEvents';
import { nodeLinkStateEventTypes, readNodeLinkControlEvent } from '../backends/NodeLinkControlEvents';
import { readNodeLinkStreamEvent } from '../backends/NodeLinkStreamEvents';
import { readLavaLyricsEvent, hasLavaLyricsPlugin } from '../backends/LavaLyricsContracts';
import { readSponsorBlockEvent } from '../backends/SponsorBlockEvents';
import type { NodeLinkDiscoveryOptions } from '../backends/NodeLinkSearchContracts';
import type { IRESTLoadTracks } from '../typings/Interfaces';
import type { LavaSearchOptions, LavaSearchResult } from '../backends/LavaSearchContracts';
import { observeOperation } from '../observability/OpenTelemetry';
import type { LyricsRequestOptions, SourceHealthResponse, NodeLinkStreamFormats } from '../backends/NodeLinkContracts';
import type { LavaLyricsData, LavaLyricsOptions } from '../backends/LavaLyricsContracts';
import type { LavalinkSponsorBlockCategory } from '../backends/LavalinkSponsorBlockContracts';
import { SourceHealthMonitor } from '../nodes/SourceHealthMonitor';
import { NodeFailover, considerAutoRebalance } from "../nodes/NodeFailover";
import { BackendDetector } from "../backends/BackendDetector";
import type { BackendAdapter } from "../backends/BackendAdapter";
import { FeatureUnavailableError } from '../errors/FeatureUnavailableError';
import { RecommendationResolver } from "../autoplay/RecommendationResolver";
import { AutoPlayManager } from "../autoplay/AutoPlayManager";
import { playbackGuard } from "../players/PlaybackGuard";
import { clearActiveRebalanceProgress, observeActiveRebalanceProgress } from '../nodes/ActiveRebalance';
import { playbackAttempt } from "../players/PlaybackAttempt";
import { recoverVoicePlayer } from '../players/VoiceRecovery';
import { serializeActiveTrack } from '../players/ActiveTrackSnapshot';
import { NodeCircuitBreaker } from '../nodes/NodeCircuitBreaker';
import { resumeSessionPlayers } from '../nodes/SessionRecovery';
import { retryDelay, retryJitter } from '../nodes/RetryDelay';
import { IManagerNodeConfig, INodeStats, ITrack, ILyricsData, IFilters } from "../typings/Interfaces";
import type { Manager } from "../core/Manager";
import type { Player } from "./Player";
import { Rest } from "./Rest";
import {
  Structure,
  generateUUID,
  stringifyWithReplacer,
  decodeTrack,
  type NodeLinkResponse,
  nodeLinkOnlyError,
} from "../Util";
import { WebSocket } from "../services/WebSocket";
import { NodeState, TrackEndReason, VoiceState } from "../typings/types";
import { Track } from "./Track";
import { YouTubeLiveChat, YouTubeLiveChatOptions } from "./YouTubeLiveChat";
import { NodeHealthMonitor } from '../nodes/NodeHealthMonitor';
import { observeNodeLoad, readNodeLoadTrend, type NodeLoadTrendSnapshot } from '../nodes/NodeLoadTrend';

type LavalinkEventBase = {
  op: "event";
  guildId: string;
};

type TrackStartEvent = LavalinkEventBase & {
  type: "TrackStartEvent";
  track: ITrack;
  playingQuality?: number | null;
};

type TrackEndEvent = LavalinkEventBase & {
  type: "TrackEndEvent";
  track: ITrack | null;
  reason: TrackEndReason;
  crossfade?: {
    durationMs?: number;
    mode?: string;
    curve?: string;
    transition?: string | null;
    nextTrack?: ITrack | null;
  };
};

type TrackStuckEvent = LavalinkEventBase & {
  type: "TrackStuckEvent";
  track?: ITrack | null;
  thresholdMs: number;
  reason?: string | null;
};

type TrackExceptionEvent = LavalinkEventBase & {
  type: "TrackExceptionEvent";
  track?: ITrack | null;
  exception: { severity: string; message?: string | null } & Record<string, any>;
};

type MixStartedEvent = LavalinkEventBase & {
  type: "MixStartedEvent";
  mixId: string;
  track: ITrack;
  volume: number;
};

type MixEndedEvent = LavalinkEventBase & {
  type: "MixEndedEvent";
  mixId: string;
  reason: string;
};

type LyricsNotFoundEvent = LavalinkEventBase & {
  type: "LyricsNotFoundEvent";
};

type LyricsFoundEvent = LavalinkEventBase & {
  type: "LyricsFoundEvent";
  lyrics?: Record<string, any>;
};

type LyricsLineEvent = LavalinkEventBase & {
  type: "LyricsLineEvent";
  lineIndex?: number;
  line?: Record<string, any>;
  skipped?: boolean;
};

type ConnectionStatusEvent = LavalinkEventBase & {
  type: "ConnectionStatusEvent";
  status?: string;
  connected?: boolean;
};

type VolumeChangedEvent = LavalinkEventBase & {
  type: "VolumeChangedEvent";
  volume?: number;
};

type FiltersChangedEvent = LavalinkEventBase & {
  type: "FiltersChangedEvent";
  filters?: Record<string, any>;
};

type SeekEvent = LavalinkEventBase & {
  type: "SeekEvent";
  position?: number;
};

type PauseEvent = LavalinkEventBase & {
  type: "PauseEvent";
  paused?: boolean;
};

type PlayerCreatedEvent = LavalinkEventBase & {
  type: "PlayerCreatedEvent";
  player?: Record<string, any>;
};

type PlayerDestroyedEvent = LavalinkEventBase & {
  type: "PlayerDestroyedEvent";
};

type PlayerReconnectingEvent = LavalinkEventBase & {
  type: "PlayerReconnectingEvent";
  reason?: string;
};

type PlayerConnectedEvent = LavalinkEventBase & {
  type: "PlayerConnectedEvent";
  voice?: Record<string, any>;
};

type EternalBoxInfoEvent = LavalinkEventBase & {
  type: "EternalBoxInfoEvent";
  track?: ITrack;
  eternalbox?: unknown;
  info?: Record<string, any>;
};

type EternalBoxJumpEvent = LavalinkEventBase & {
  type: "EternalBoxJumpEvent";
  track?: ITrack;
  eternalbox?: unknown;
};

type StreamMetadataEvent = LavalinkEventBase & {
  type: "StreamMetadataEvent";
  track?: ITrack;
  stream?: unknown;
  metadata?: Record<string, any>;
};

type WebSocketClosedEvent = LavalinkEventBase & {
  type: "WebSocketClosedEvent";
  code: number;
  reason: string;
  byRemote: boolean;
};

type WorkerFailedEvent = {
  op: "event";
  type: "WorkerFailedEvent";
  affectedGuilds: string[];
  message?: string;
};

type LavalinkEventPayload =
  | TrackStartEvent
  | TrackEndEvent
  | TrackStuckEvent
  | TrackExceptionEvent
  | MixStartedEvent
  | MixEndedEvent
  | ConnectionStatusEvent
  | VolumeChangedEvent
  | FiltersChangedEvent
  | SeekEvent
  | PauseEvent
  | PlayerCreatedEvent
  | PlayerDestroyedEvent
  | PlayerReconnectingEvent
  | PlayerConnectedEvent
  | EternalBoxInfoEvent
  | EternalBoxJumpEvent
  | StreamMetadataEvent
  | LyricsFoundEvent
  | LyricsLineEvent
  | LyricsNotFoundEvent
  | WebSocketClosedEvent
  | WorkerFailedEvent;

export class Node {
  public readonly manager: Manager;
  public readonly uuid: string;
  public host: string;
  public port: number;
  public identifier: string;
  public password: string;
  public pathVersion: string;
  public connected: boolean = false;
  public destroyed: boolean = false;
  public reconnectTimeout?: NodeJS.Timeout;
  public reconnectAttempts: number = 0;
  public retryAmount: number;
  public retryDelay: number = 60000;
  public readonly retryJitter: number;
  public resumed: boolean = false;
  public resumeTimeout: number = 60000;
  private resumeUpdateTimeout?: NodeJS.Timeout;
  private resumeUpdateAttempts: number = 0;
  private resumeUpdateInProgress: boolean = false;
  private resumeUpdateGeneration = 0;
  private resumeUpdateMaxAttempts: number = 5;
  private resumeUpdateBaseDelay: number = 2000;
  private resumeWindowTimeout?: NodeJS.Timeout;
  private resumeWindowActive: boolean = false;
  private pendingRecovery: boolean = false;
  private recoveryInProgress: boolean = false;
  public regions: string[];
  public secure: boolean;
  // Empty until the backend provides its ready payload.
  public sessionId: string = "";
  public priority?: number;
  public socket?: WebSocket | null;
  public stats?: INodeStats;
  public statsReceivedAt?: number;
  public info?: any;
  public version?: string;
  public isNodeLink: boolean = false;
  public backend?: BackendAdapter;
  private backendReady: Promise<void> = Promise.resolve();
  private backendGeneration = 0;
  public readonly sourceHealth = new SourceHealthMonitor();
  private backendRefresh?: Promise<boolean>;
  public backendRefreshedAt?: number;
  private authenticationFailed = false;
  private connecting = false;
  private readyTimeout?: NodeJS.Timeout;
  private readonly voiceReconnectTimers = new Map<Player, { timer: NodeJS.Timeout; waiting: () => boolean }>();
  private readonly readyTimeoutMs: number;
  public url: string;
  public rest: Rest;
  private lastStats?: { players: number; playingPlayers: number };
  public state: NodeState = NodeState.DISCONNECTED;
  public capabilities: Set<string> = new Set();
  public readonly circuit: NodeCircuitBreaker;
  public draining = false;

  constructor(manager: Manager, config: IManagerNodeConfig) {
    this.retryJitter = retryJitter(config.retryJitter !== undefined ? config.retryJitter : manager.options.node?.retryJitter);
    this.circuit = new NodeCircuitBreaker(manager.options.node?.circuitBreaker);
    this.manager = manager;
    this.uuid = generateUUID(config.host, config.port);
    this.host = config.host;
    this.port = config.port;
    this.identifier = config.identifier ?? this.uuid;
    this.password = config.password || "youshallnotpass";
    this.regions = [...(config.regions ?? [])];
    this.pathVersion = config.pathVersion || "v4";
    this.retryDelay = config.retryDelay ?? this.manager.options.node?.retryDelay ?? 30000;
    this.retryAmount = config.retryAmount ?? this.manager.options.node?.retryAmount ?? 5;
    this.priority = config.priority ?? 0;
    this.readyTimeoutMs = config.readyTimeoutMs ?? 10000;
    this.secure = config.secure;
    this.resumeTimeout = this.manager.options.resumeTimeout ?? 60000;
    this.url = `${this.secure ? "https" : "http"}://${
      this.address
    }/${this.pathVersion}/`;
    this.rest = new (Structure.get("Rest"))(this);

    this.manager.emit(
      "debug",
      `NyxLink > Node >> New node initialized. Identifier: ${this.identifier} (${this.host}:${this.port}), UUID: ${this.uuid}`
    );
  }

  public get latency(): number {
    if (!this.socket) return -1;
    return this.socket.latency;
  }

  /** Timestamp of the last correlated WebSocket pong on the current socket. */
  public get latencyMeasuredAt(): number | undefined {
    return this.socket?.latencyMeasuredAt;
  }

  public get health() {
    return NodeHealthMonitor.inspect(this, this.manager.options.node);
  }

  /** Sustained-load evidence; no autonomous transfer or polling. */
  public get loadTrend(): NodeLoadTrendSnapshot {
    return readNodeLoadTrend(this);
  }

  public assertFeature(feature: string): void {
    if (!this.isNodeLink || this.backend?.kind === 'lavalink' || this.backend?.featureStatus(feature) === 'unavailable') {
      throw new FeatureUnavailableError(feature, this.backend?.kind ?? 'unknown');
    }
  }

  public getPenalties(): number {
    if (!this.stats) return 0;
    const cpuLoad = systemLoadPressure(this);
    const players = this.stats.playingPlayers;
    if (cpuLoad === undefined || !Number.isFinite(players) || players < 0) return Infinity;
    return players + (cpuLoad * 100);
  }

  public ping(): Promise<number> {
    if (!this.connected || !this.socket) {
      return Promise.reject(new Error("Node is not connected."));
    }
    return this.socket.ping();
  }

  /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
  public createYouTubeLiveChat(
    identifier: string,
    options?: YouTubeLiveChatOptions
  ): YouTubeLiveChat {
    if (!this.isNodeLink) {
      throw nodeLinkOnlyError("youtubeLiveChat");
    }
    return new YouTubeLiveChat(this, identifier, options);
  }

  /** Lavalink SponsorBlock plugin only; categories never change automatically. */
  public getLavalinkSponsorBlockCategories(guildId: string): Promise<LavalinkSponsorBlockCategory[]> {
    return this.rest.getLavalinkSponsorBlockCategories(guildId);
  }
  public setLavalinkSponsorBlockCategories(guildId: string, categories: LavalinkSponsorBlockCategory[]): Promise<void> {
    return this.rest.setLavalinkSponsorBlockCategories(guildId, categories);
  }
  public clearLavalinkSponsorBlockCategories(guildId: string): Promise<void> {
    return this.rest.clearLavalinkSponsorBlockCategories(guildId);
  }

  /** Lavalink LavaSearch plugin; use a provider-supported query prefix. */
  /** Native NodeLink discovery; inspect entity metadata before queueing. */
  public loadNodeLinkSearch(query: string, options?: NodeLinkDiscoveryOptions): Promise<IRESTLoadTracks> {
    return this.rest.loadNodeLinkSearch(query, options);
  }

  public loadSearch(query: string, options?: LavaSearchOptions): Promise<LavaSearchResult | null> {
    return this.rest.loadSearch(query, options);
  }

  /** Lavalink LavaLyrics plugin only; NodeLink has a different lyrics contract. */
  public async getLavaLyrics(
    track: string | ITrack | Track | { encoded?: string },
    options?: LavaLyricsOptions
  ): Promise<LavaLyricsData | null> {
    const encoded = typeof track === 'string' ? track : track?.encoded;
    if (!encoded) throw new TypeError('getLavaLyrics requires an encoded track');
    return this.rest.getLavaLyrics(encoded, options);
  }

  /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
  public async loadLyrics(
    track: string | ITrack | Track | { encoded?: string },
    options?: string | LyricsRequestOptions
  ): Promise<NodeLinkResponse<ILyricsData | Record<string, any>> | null> {
    const encoded =
      typeof track === "string" ? track : track?.encoded;
    if (!encoded) {
      throw new Error("loadLyrics requires an encoded track string or object with an encoded field.");
    }
    return this.rest.loadLyrics(encoded, options);
  }

  /** Explicit optional MusicBrainz/Fanart.tv lookup through NodeLink. */
  public loadMedia(lookup: NodeLinkMediaLookup): Promise<NodeLinkMediaLookupResult> {
    return this.rest.loadMedia(lookup);
  }

  public getSourceHealth(): Promise<SourceHealthResponse> {
    return this.rest.getSourceHealth();
  }

  /** Newer NodeLink source format catalogue; returns JSON, not audio. */
  public getStreamFormats(
    track: string | ITrack | Track | { encoded?: string },
    options: { itag?: number; signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<NodeLinkStreamFormats> {
    const encoded = typeof track === 'string' ? track : track?.encoded;
    if (!encoded) throw new TypeError('getStreamFormats requires an encoded track');
    return this.rest.getStreamFormats(encoded, options);
  }

  /** Newer NodeLink: original compressed bytes, not decoded PCM. */
  public loadSourceStream(
    track: string | ITrack | Track | { encoded?: string },
    options: { itag?: number; position?: number; range?: string; signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<{ stream: NodeJS.ReadableStream; headers: Record<string, any>; statusCode: number }> {
    const encoded = typeof track === 'string' ? track : track?.encoded;
    if (!encoded) throw new TypeError('loadSourceStream requires an encoded track');
    const { itag, position, range, signal, timeoutMs } = options;
    return this.rest.loadStream(
      { encodedTrack: encoded, format: 'passthrough', ...(itag === undefined ? {} : { itag }), ...(position === undefined ? {} : { position }) },
      { range, signal, timeoutMs }
    );
  }

  /**
   * NodeLink-only decoded audio. Optional seekMode:'pcm-trim' supports
   * raw PCM (not WAV) and decodes from the beginning before cropping
   * locally, with a maximum offset of 30 seconds.
   */
  public async loadDirectStream(
    track: string | ITrack | Track | { encoded?: string },
    volume?: number,
    position?: number,
    filters?: IFilters | Record<string, any>,
    options: { signal?: AbortSignal; timeoutMs?: number; seekMode?: 'server' | 'pcm-trim' } = {}
  ): Promise<{ stream: NodeJS.ReadableStream; headers: Record<string, any> }> {
    const encoded =
      typeof track === "string" ? track : track?.encoded;
    if (!encoded) {
      throw new Error("loadDirectStream requires an encoded track string or object with an encoded field.");
    }
    const payload: {
      encodedTrack: string;
      volume?: number;
      position?: number;
      filters?: IFilters | Record<string, any>;
    } = { encodedTrack: encoded };
    if (volume !== undefined) payload.volume = volume;
    if (position !== undefined) payload.position = position;
    if (filters !== undefined) payload.filters = filters;
    return this.rest.loadStream(payload, options);
  }

  /** NodeLink-only feature. See https://github.com/PerformanC/NodeLink */
  public async getDirectStream(
    track: string | ITrack | Track | { encoded?: string },
    itag?: number | null
  ): Promise<any | null> {
    const encoded =
      typeof track === "string" ? track : track?.encoded;
    if (!encoded) {
      throw new Error("getDirectStream requires an encoded track string or object with an encoded field.");
    }
    return this.rest.trackStream(encoded, itag);
  }

  public get address(): string {
    return `${this.host}:${this.port}`;
  }

  public setState(state: NodeState): void {
    const oldState = this.state;
    this.state = state;
    this.manager.emit("nodeStateChange", this, oldState, state);
  }

  /** Distinct node identifiers sharing one endpoint need distinct resume keys. */
  private get sessionStoragePath(): string {
    return `nodes.${this.uuid}.sessions.${generateUUID(this.identifier, 0)}`;
  }

  /** Legacy host/port sessions are only safe when this endpoint is unique. */
  private async loadStoredSessionId(): Promise<string | undefined> {
    const scoped = await this.manager.database.get<{ sessionId: string }>(this.sessionStoragePath);
    if (isSessionId(scoped?.sessionId)) return scoped.sessionId;
    const shared = [...this.manager.nodes.nodes.values()].some(node =>
      node !== this && node.uuid === this.uuid);
    if (shared) return undefined;
    const legacy = await this.manager.database.get<{ sessionId: string }>(`nodes.${this.uuid}`);
    return isSessionId(legacy?.sessionId) ? legacy.sessionId : undefined;
  }

  public async connect(): Promise<void> {
    if (this.destroyed || this.manager.destroyed || this.connected || this.connecting || this.state === NodeState.CONNECTING && this.socket) return;
    // A manual connection takes ownership of a previously scheduled retry.
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = undefined;
    this.connecting = true;
    return observeOperation(this.manager, 'nyxlink.connect', async () => {
    try {
    this.setState(NodeState.CONNECTING);
    if (this.destroyed || this.manager.destroyed) return;
    this.manager.emit(
      "debug",
      `NyxLink > Node -> Attempting connection to ${this.identifier} (${this.host}:${this.port}).`
    );

    if (this.destroyed || this.manager.destroyed) return;
    const sessionId = await this.loadStoredSessionId();
    if (this.destroyed || this.manager.destroyed) return;

    let headers: Record<string, string> = {
      Authorization: this.password,
      "User-Id": this.manager.clientId,
      "Client-Name": this.manager.options.clientName || "NyxLink",
    };
    
    if (this.manager.options.resume && sessionId) {
      headers["Session-Id"] = sessionId;
      this.manager.emit(
        "debug",
        `NyxLink > Node > Connect > Resuming a stored session for ${this.identifier}`
      );
    }

    this.manager.emit(
      "debug",
      `NyxLink > Node >> WebSocket handshake prepared for ${this.identifier}. Resume: ${Boolean(headers["Session-Id"])}.`
    );

    if (this.destroyed || this.manager.destroyed) return;
    const socket: WebSocket = new (Structure.get("WebSocket"))(
      `ws${this.secure ? "s" : ""}://${
        this.address
      }/${this.pathVersion}/websocket`,
      {
        headers,
      }
    );
    this.socket = socket;
    socket.on('open', () => { if (this.socket === socket && !this.destroyed) void this.open(); });
    socket.on('close', event => { if (this.socket === socket && !this.destroyed) void this.close(event); });
    socket.on('message', event => { if (this.socket === socket && !this.destroyed) void this.message(event); });
    socket.on('error', event => { if (this.socket === socket && !this.destroyed) this.error(event); });
    } finally {
      this.connecting = false;
    }
    });
  }

  private calculateReconnectDelay(): number {
    return retryDelay(this.retryDelay, this.reconnectAttempts, this.retryJitter, 300000);
  }

  /** A single protected stats request may close a circuit after its cooldown. */
  public async probe(): Promise<boolean> {
    if (this.destroyed || this.manager.destroyed || !this.connected) return false;
    const socket = this.socket;
    const session = this.sessionId;
    const backend = this.backend;
    const generation = this.backendGeneration;
    const previousStats = this.stats;
    const previousTimestamp = this.statsReceivedAt;
    try {
      const stats = await this.rest.getStats();
      if (!stats || this.destroyed || this.manager.destroyed || !this.connected ||
          this.socket !== socket || this.sessionId !== session ||
          this.backend !== backend || this.backendGeneration !== generation) return false;
      validateStatsResponse(stats);
      // A newer WebSocket stats event (or another completed probe) wins.
      if (this.stats === previousStats && this.statsReceivedAt === previousTimestamp) {
        this.stats = stats;
        this.statsReceivedAt = Date.now();
        observeNodeLoad(this, 'rest');
        considerAutoRebalance(this);
      }
      return this.circuit.state === 'closed';
    } catch { return false; }
  }

  public reconnect(): void {
    const canRetry = () => !this.destroyed && !this.manager.destroyed && !this.connected &&
      !this.connecting && !(this.state === NodeState.CONNECTING && this.socket) &&
      Number.isInteger(this.retryAmount) && this.reconnectAttempts < this.retryAmount;
    if (this.reconnectTimeout || !canRetry()) return;
    // Publish the timer before synchronous observers can re-enter reconnect,
    // manually connect or destroy the node. Only this timer owns its retry.
    const timer = setTimeout(() => {
      if (this.reconnectTimeout !== timer) return;
      this.reconnectTimeout = undefined;
      if (!canRetry()) return;
      this.reconnectAttempts++;
      void this.connect().catch(error => {
        if (this.destroyed || this.manager.destroyed || this.connected || this.connecting) return;
        const failure = error instanceof Error ? error : new Error(String(error));
        this.reportReconnectObserver(() => this.error({ error: failure }));
        if (this.destroyed || this.manager.destroyed || this.connected || this.connecting) return;
        void this.close({ code: 1006, reason: failure.message }).catch(closeError =>
          this.reportReconnectObserver(() => this.manager.emit('nodeError', this, closeError instanceof Error ? closeError : new Error(String(closeError)))));
      });
    }, this.calculateReconnectDelay());
    this.reconnectTimeout = timer;
    this.reportReconnectObserver(() => this.setState(NodeState.CONNECTING));
    if (this.reconnectTimeout === timer && canRetry()) {
      this.reportReconnectObserver(() => this.manager.emit('nodeReconnecting', this, this.reconnectAttempts + 1));
    }
  }

  /** Observer exceptions must not strand or duplicate reconnect work. */
  private reportReconnectObserver(callback: () => void): void {
    try { callback(); }
    catch (error) {
      try { this.manager.emit('nodeError', this, error instanceof Error ? error : new Error(String(error))); }
      catch { /* an error observer also threw */ }
    }
  }

  private resetResumeUpdateState(): void {
    this.resumeUpdateGeneration++;
    this.resumeUpdateAttempts = 0;
    this.resumeUpdateInProgress = false;
    if (this.resumeUpdateTimeout) {
      clearTimeout(this.resumeUpdateTimeout);
      this.resumeUpdateTimeout = undefined;
    }
  }

  private cancelResumeWindow(): void {
    this.resumeWindowActive = false;
    if (this.resumeWindowTimeout) {
      clearTimeout(this.resumeWindowTimeout);
      this.resumeWindowTimeout = undefined;
    }
  }

  private startResumeWindow(): void {
    if (!this.manager.options.resume) return;
    this.cancelResumeWindow();
    this.resumeWindowActive = true;
    const windowMs = Math.max(15000, Math.min(this.resumeTimeout, 30000));

    this.resumeWindowTimeout = setTimeout(() => {
      this.resumeWindowTimeout = undefined;
      this.resumeWindowActive = false;
      if (this.pendingRecovery && !this.recoveryInProgress) {
        if (this.state !== NodeState.READY) {
          this.manager.emit(
            "debug",
            `NyxLink > Node >> Resume window expired for ${this.identifier}, waiting for READY before recovery.`
          );
          return;
        }
        this.startDisasterRecovery("resume window expired");
      }
    }, windowMs);
  }

  private scheduleResumeUpdateRetry(delayMs: number): void {
    if (this.destroyed || !this.connected) return;
    if (this.resumeUpdateTimeout) {
      clearTimeout(this.resumeUpdateTimeout);
    }
    const generation = this.resumeUpdateGeneration;
    const session = this.sessionId;
    const socket = this.socket;
    this.resumeUpdateTimeout = setTimeout(() => {
      if (this.resumeUpdateGeneration !== generation) return;
      this.resumeUpdateTimeout = undefined;
      if (this.sessionId !== session || this.socket !== socket) return;
      void this.enableResumeWithRetry();
    }, delayMs);
  }

  private async enableResumeWithRetry(): Promise<void> {
    if (this.destroyed || !this.connected || !this.manager.options.resume) return;
    if (!this.sessionId) return;
    if (this.resumeUpdateInProgress) return;

    this.resumeUpdateInProgress = true;
    const sessionId = this.sessionId;
    const socket = this.socket;
    const generation = this.resumeUpdateGeneration;
    const active = () => !this.destroyed && !this.manager.destroyed && this.connected &&
      this.socket === socket && this.sessionId === sessionId && this.resumeUpdateGeneration === generation;
    try {
      const response = await this.rest.updateSession(
        this.manager.options.resume,
        this.resumeTimeout / 1000
      );
      if (response == null || response.resuming !== this.manager.options.resume) {
        throw new Error('Backend did not confirm resume configuration');
      }
      if (!active()) return;
      this.resetResumeUpdateState();
      this.manager.emit(
        "debug",
        `NyxLink > Node > Resume enabled for session ${this.sessionId} on ${this.identifier}.`
      );
    } catch (error) {
      if (!active()) return;
      this.resumeUpdateAttempts++;
      const attempt = this.resumeUpdateAttempts;
      const delay = Math.min(
        this.resumeUpdateBaseDelay * Math.pow(1.5, attempt - 1),
        30000
      );
      this.manager.emit(
        "debug",
        `NyxLink > Node > Failed to enable resume for ${this.identifier} (attempt ${attempt}/${this.resumeUpdateMaxAttempts}). Retrying in ${Math.round(
          delay / 1000
        )}s. Error: ${error instanceof Error ? error.message : String(error)}`
      );
      if (active() && attempt < this.resumeUpdateMaxAttempts) {
        this.scheduleResumeUpdateRetry(delay);
      }
    } finally {
      if (active()) this.resumeUpdateInProgress = false;
    }
  }

  private async startDisasterRecovery(reason: string): Promise<void> {
    if (this.recoveryInProgress) return;
    this.recoveryInProgress = true;
    this.pendingRecovery = false;
    const session = this.sessionId;
    const socket = this.socket;
    const generation = this.backendGeneration;
    const current = () => !this.destroyed && !this.manager.destroyed &&
        this.sessionId === session && this.socket === socket && this.backendGeneration === generation;
    // Observer failures must not abort other guild restores or turn an
    // acknowledged restart into a false playerRecoveryFailed event.
    const notify = (callback: () => void): void => {
      try { callback(); } catch (error) {
        try {
          this.manager.emit("nodeError", this, error instanceof Error ? error : new Error(String(error)));
        } catch { /* observer failure */ }
      }
    };
    try {
      notify(() => this.manager.emit(
        "debug",
        `NyxLink > Node >> Session not resumed for node ${this.identifier}. Starting disaster recovery (${reason}).`
      ));
      const playersOnNode = this.manager.players.filter(player => player.node === this);
      await Promise.all(playersOnNode.map(async player => {
        const active = () => current() && !player.destroyed && player.node === this &&
            this.manager.players.get(player.guildId) === player;
        if (!active()) return;
        notify(() => this.manager.emit('playerRecoveryStarted', player));
        if (!active()) return;
        let success = false;
        try {
          success = await player.restart({ startQueued: false });
        } catch (error) {
          if (active()) notify(() => this.manager.emit('nodeError', this, error instanceof Error ? error : new Error(String(error))));
        }
        if (active()) notify(() => this.manager.emit(success ? 'playerRecoverySuccess' : 'playerRecoveryFailed', player));
      }));
    } finally {
      this.recoveryInProgress = false;
    }
  }

  private invalidateBackendRefresh(): void {
    this.backendGeneration++;
    this.circuit.invalidateContext();
    this.backendRefresh = undefined;
    this.sourceHealth.clear();
  }

  private clearBackendMetadata(): void {
    this.isNodeLink = false;
    this.backend = undefined;
    // Never mutate the old adapter's advertised capability set.
    this.capabilities = new Set();
    this.info = undefined;
    this.version = undefined;
    this.backendRefreshedAt = undefined;
  }

  /** Refresh /v4/info once per connection; old responses cannot replace current metadata. */
  public refreshBackend(): Promise<boolean> {
    if (this.destroyed || this.manager.destroyed || !this.connected) return Promise.resolve(false);
    if (this.backendRefresh) return this.backendRefresh;
    const generation = this.backendGeneration;
    const socket = this.socket;
    const current = () => !this.destroyed && !this.manager.destroyed && this.connected &&
      this.backendGeneration === generation && this.socket === socket;
    const operation: Promise<boolean> = Promise.resolve().then(() => observeOperation(this.manager, 'nyxlink.capabilities', async () => {
      if (!current()) return false;
      try {
        const result = await this.rest.getInfoWithHeaders();
        if (!current() || !result) return false;
        const capabilities = new Set<string>();
        const adapter = BackendDetector.detect(result.data, result.headers, capabilities);
        if (!adapter) return false;
        this.backend = adapter;
        this.capabilities = capabilities;
        this.isNodeLink = adapter.kind === 'nodelink';
        this.info = result.data;
        this.version = adapter.version;
        this.backendRefreshedAt = Date.now();
        return true;
      } catch (error) {
        if (current()) this.manager.emit('debug', `NyxLink > Node > Backend metadata refresh failed for ${this.identifier}`);
        return false;
      }
    }, result => result ? 'success' : 'resolved')).finally(() => {
      if (this.backendRefresh === operation) this.backendRefresh = undefined;
    });
    this.backendRefresh = operation;
    return operation;
  }

  protected async open(): Promise<void> {
    if (this.destroyed || this.manager.destroyed) return;
    this.invalidateBackendRefresh();
    const generation = this.backendGeneration;
    const socket = this.socket;
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = undefined;
    this.stats = undefined;
    this.statsReceivedAt = undefined;
    this.clearBackendMetadata();
    this.connected = true;
    this.setState(NodeState.CONNECTED);
    const current = () => !this.destroyed && !this.manager.destroyed && this.connected &&
      this.backendGeneration === generation && this.socket === socket;
    if (!current()) return;
    if (this.readyTimeout) clearTimeout(this.readyTimeout);
    this.readyTimeout = setTimeout(() => {
      if (!current()) return;
      this.readyTimeout = undefined;
      if (this.state !== NodeState.READY) socket?.close(1011, 'No valid ready payload');
    }, this.readyTimeoutMs);
    this.readyTimeout.unref();
    this.backendReady = this.refreshBackend().then(() => {
      if (current()) this.manager.emit('nodeConnected', this);
    });
    await this.backendReady;
  }

  protected async close(event: { code: number; reason: string }): Promise<void> {
    // A socket can report close more than once while recovery awaits network I/O.
    // Only the first notification owns disconnection and failover handling.
    if (this.destroyed || (this.state === NodeState.DISCONNECTED && !this.connected)) return;
    this.invalidateBackendRefresh();
    const closeGeneration = this.backendGeneration;
    // Capture and detach the socket before notifying consumers; a listener may
    // reconnect synchronously and install a newer socket instance.
    const closingSocket = this.socket;
    this.socket = null;
    // Consumer callbacks are observational and must not interrupt disconnection
    // cleanup. Report listener failures if a separate error observer is available.
    const notify = (callback: () => void): void => {
      try { callback(); } catch (error) {
        try {
          this.manager.emit("nodeError", this, error instanceof Error ? error : new Error(String(error)));
        } catch { /* an error observer also threw */ }
      }
    };
    const closingThisConnection = () => !this.destroyed &&
      this.backendGeneration === closeGeneration && !this.connected &&
      this.state === NodeState.DISCONNECTED;
    this.clearVoiceReconnects();
    if (this.readyTimeout) clearTimeout(this.readyTimeout);
    this.readyTimeout = undefined;
    const { code, reason } = event;
    if (this.connected) this.connected = false;
    notify(() => this.setState(NodeState.DISCONNECTED));
    this.resetResumeUpdateState();

    notify(() => this.manager.emit("debug", `NyxLink > Node <- Disconnected from ${this.identifier}. Code: ${code}, Reason: ${reason}.`));
    try { closingSocket?.close(); }
    catch (error) {
      notify(() => this.manager.emit("nodeError", this, error instanceof Error ? error : new Error(String(error))));
    }
    notify(() => this.manager.emit("nodeDisconnect", this, code, reason));

    // A listener might have begun a new connection. Its timers and socket
    // belong to a newer lifecycle and must not be touched by this close.
    if (!closingThisConnection()) return;
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = undefined;

    let orphanedPlayers = this.manager.players.filter((p) => p.node === this);
    let moved = false;

    if (orphanedPlayers.length > 0 && this.manager.options.node?.autoMovePlayers) {
        const transfers = await Promise.all(orphanedPlayers.map(async player => {
          try {
            return await NodeFailover.move(player, this);
          } catch (error) {
            // One failed recovery must not abort disconnection handling for
            // every other guild or skip the reconnect/orphan policy.
            const failure = error instanceof Error ? error : new Error(String(error));
            notify(() => this.manager.emit("nodeError", this, failure));
            return { status: 'failed' as const, attempts: 0 };
          }
        }));
        const destinations = new Map<Node, Player[]>();
        orphanedPlayers.forEach((player, index) => {
          const result = transfers[index];
          // A recovery result is only authoritative while the player actually
          // belongs to that live destination; ownership may change meanwhile.
          if (result.status === 'recovered' && result.node && !player.destroyed &&
              player.node === result.node && result.node !== this &&
              result.node.connected && !result.node.destroyed) {
            const group = destinations.get(result.node) ?? [];
            group.push(player);
            destinations.set(result.node, group);
          }
        });
        for (const [target, players] of destinations) {
          notify(() => this.manager.emit('playersMoved', players, this, target));
        }
        // An ACKed transfer can still land on a node that disconnects
        // immediately. Such a player is not recovered and must be reported
        // as orphaned rather than silently omitted from cleanup.
        orphanedPlayers = orphanedPlayers.filter(player =>
          !player.destroyed && (player.node === this ||
            !player.node.connected || player.node.destroyed));
        moved = orphanedPlayers.length === 0;
    }

    // A new connection may have opened while transfers were awaiting I/O.
    // Never apply the old disconnect's retry or destruction policy to it.
    if (!closingThisConnection()) return;
    if (this.authenticationFailed) this.reconnectAttempts = this.retryAmount;
    if (this.reconnectAttempts >= this.retryAmount) {
        if (!moved && orphanedPlayers.length > 0) {
            this.manager.emit("debug", `NyxLink > Node >> Node disconnected permanently. Destroying ${orphanedPlayers.length} players.`);
            if (!this.manager.options.node?.failover?.preserveOnFailure) {
              for (const player of orphanedPlayers) {
                try {
                  await player.destroy("Node disconnected permanently");
                } catch (error) {
                  // A failing guild storage/voice cleanup must not prevent
                  // other orphaned guilds or this node from being cleaned up.
                  const failure = error instanceof Error ? error : new Error(String(error));
                  try { this.manager.emit("nodeError", this, failure); } catch { /* observer failure */ }
                }
              }
            }
            notify(() => this.manager.emit("playersOrphaned", orphanedPlayers, this));
        }

        if (this.reconnectAttempts >= this.retryAmount && closingThisConnection()) {
            await this.destroy();
        }
    } else {
        if (!moved && orphanedPlayers.length > 0 && this.manager.options.resume) {
            this.pendingRecovery = true;
            this.startResumeWindow();
        }
        if (!moved && orphanedPlayers.length > 0) {
             this.manager.emit("debug", `NyxLink > Node >> Node disconnected (Code ${code}). Attempting reconnect. Keeping ${orphanedPlayers.length} players waiting for resume.`);
        }
        this.reconnect();
    }
  }

  protected async message({ data }: { data: string | Buffer }): Promise<void> {
    if (this.destroyed) return;
    let payload;
    try {
      payload = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    } catch (e) {
      this.manager.emit(
        "debug",
        `NyxLink > Node > Rejected malformed payload from ${this.identifier}.`
      );
      return;
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.op !== 'string') return;
    const messageSocket = this.socket;
    const messageGeneration = this.backendGeneration;
    const messageBackend = this.backend;
    const messageSession = this.sessionId;
    const fencedPlayerEvent = payload.op === 'event' && (nodeLinkStateEventTypes.has(payload.type) ||
        payload.type === 'PlayerCreatedEvent' || payload.type === 'LyricsFoundEvent' ||
        payload.type === 'LyricsLineEvent' || payload.type === 'LyricsNotFoundEvent' ||
        payload.type === 'StreamMetadataEvent' || payload.type === 'EternalBoxInfoEvent' || payload.type === 'EternalBoxJumpEvent');
    const eventPlayer = fencedPlayerEvent && typeof payload.guildId === 'string' ? this.manager.players.get(payload.guildId) : undefined;
    const eventGuard = eventPlayer ? playbackGuard(eventPlayer) : undefined;
    const eventTicket = eventGuard?.ticket;
    const eventTrack = eventPlayer?.current;
    const filterFence = payload.type === 'FiltersChangedEvent' && eventPlayer ? captureFilterEventFence(eventPlayer) : undefined;
    // All raw observers receive detached messages, including ready, stats and
    // playerUpdate. Observers cannot rewrite core state or plugin contracts.
    this.manager.emit("nodeRaw", this, structuredClone(payload));
    const currentPluginEvent = () => !this.destroyed && !this.manager.destroyed &&
        this.socket === messageSocket && this.backendGeneration === messageGeneration &&
        this.backend === messageBackend && this.sessionId === messageSession;
    if (!currentPluginEvent()) return;
    this.manager.pluginEvents?.dispatch(this, payload, currentPluginEvent);
    if (!currentPluginEvent()) return;

    if (payload.op === 'event' && (payload.type === 'SourceHealthSnapshotEvent' || payload.type === 'SourceHealthChangeEvent')) {
      await this.backendReady;
      if (this.destroyed || this.manager.destroyed || !this.connected || !this.isNodeLink ||
          this.socket !== messageSocket || this.backendGeneration !== messageGeneration ||
          this.sessionId !== messageSession) return;
      let event;
      try { event = this.sourceHealth.apply(payload); }
      catch {
        this.manager.emit('debug', `NyxLink > Node > Rejected invalid source health event from ${this.identifier}.`);
        return;
      }
      if (event?.type === 'SourceHealthSnapshotEvent') this.manager.emit('sourceHealthSnapshot', this, event);
      else if (event?.type === 'SourceHealthChangeEvent') this.manager.emit('sourceHealthChange', this, event);
      return;
    }

    const player = this.manager.players.get(payload.guildId);
    if (player && (player.destroyed || player.node !== this)) return;
    if (!player && payload.guildId) {
      this.manager.emit(
        "debug",
        `NyxLink > Node >> Payload for non-existent player. GuildId: ${payload.guildId}, OP: ${payload.op}.`
      );
      return;
    }

    let loggedByCase = false;

    switch (payload.op) {
      case "ready":
        if (!isSessionId(payload.sessionId) || typeof payload.resumed !== 'boolean') return;
        const readySocket = this.socket;
        const readyGeneration = this.backendGeneration;
        const readyConnection = () => !this.destroyed && !this.manager.destroyed && this.connected &&
          this.socket === readySocket && this.backendGeneration === readyGeneration;
        await this.backendReady;
        if (!readyConnection()) return;
        this.manager.emit(
          "debug",
          `NyxLink > Node >> READY for ${this.identifier}. Resumed: ${payload.resumed}.`
        );

        if (!readyConnection()) return;
        if (this.sessionId !== payload.sessionId) {
          this.resetResumeUpdateState();
          this.circuit.invalidateContext();
        }
        this.sessionId = payload.sessionId;
        const readySession = this.sessionId;
        const ownsReady = () => readyConnection() && this.sessionId === readySession;
        this.resumed = payload.resumed;
        this.reconnectAttempts = 0;
        if (this.readyTimeout) clearTimeout(this.readyTimeout);
        this.readyTimeout = undefined;
        this.setState(NodeState.READY);
        if (!ownsReady()) return;

        await this.manager.database.set(this.sessionStoragePath, {
          sessionId: readySession,
        });
        if (!ownsReady()) return;

        if (this.manager.options.resume) {
          void this.enableResumeWithRetry();
        }

        this.manager.emit("nodeReady", this, payload);
        if (!ownsReady()) return;

        if (this.manager.options.resume) {
          if (this.resumed) {
            this.manager.emit("nodeResume", this);
            if (!ownsReady()) return;
            this.pendingRecovery = false;
            this.cancelResumeWindow();
            this._resumePlayers();
          } else {
            this.pendingRecovery = true;
            if (!this.resumeWindowActive) {
              void this.startDisasterRecovery("resume not confirmed");
            } else {
              this.manager.emit(
                "debug",
                `NyxLink > Node >> Resume window active for ${this.identifier}; delaying recovery.`
              );
            }
          }
        }

        loggedByCase = true;
        break;
      case "stats":
        const statsPayload: unknown = payload;
        try { validateStatsResponse(statsPayload); }
        catch {
          this.manager.emit('debug', `NyxLink > Node > Rejected invalid node statistics from ${this.identifier}.`);
          return;
        }
        delete payload.op;
        this.stats = normalizeBackendStats(this.backend?.kind ?? (this.isNodeLink ? 'nodelink' : undefined), payload as INodeStats);
        this.statsReceivedAt = Date.now();
        observeNodeLoad(this, 'websocket');
        considerAutoRebalance(this);
        if (
          !this.lastStats ||
          this.stats.players !== this.lastStats.players ||
          this.stats.playingPlayers !== this.lastStats.playingPlayers
        ) {
          this.lastStats = {
            players: this.stats.players,
            playingPlayers: this.stats.playingPlayers,
          };
          this.manager.emit(
            "debug",
            `NyxLink > Node <- Node ${
              this.identifier
            } STATS updated. Stats: ${stringifyWithReplacer(this.stats)}.`
          );
        }
        loggedByCase = true;
        break;
      case "playerUpdate":
        if (!player) {
          loggedByCase = true;
          break;
        }
        const currentState = payload.state;
        if (!currentState || typeof currentState !== 'object' || Array.isArray(currentState) ||
            typeof currentState.connected !== 'boolean' ||
            typeof currentState.position !== 'number' || !Number.isFinite(currentState.position) || currentState.position < 0 ||
            typeof currentState.time !== 'number' || !Number.isFinite(currentState.time) || currentState.time < 0 ||
            typeof currentState.ping !== 'number' || !Number.isFinite(currentState.ping) ||
            (currentState.ping < 0 && currentState.ping !== -1)) {
          this.manager.emit('debug', `NyxLink > Node > Rejected invalid player state from ${this.identifier}.`);
          return;
        }
        const observedTrack = player.current;
        const observedTicket = playbackGuard(player).ticket;
        const lastState = player.get<{
          connected: boolean;
          position: number;
          ping: number;
          time: number;
        }>("lastState");

        player.connected = currentState.connected;
        player.ping = currentState.ping;

        if (player.current) {
          const shouldPreservePosition = Boolean(
            !currentState.connected &&
              lastState?.connected &&
              lastState.position > 0
          );
          if (!shouldPreservePosition || currentState.position > 0) {
            player.current.position = currentState.position;
            player.current.time = currentState.time;
            player.updateData("current.position", currentState.position);
          }
          if (shouldPreservePosition && lastState) {
            player.set("lastKnownPosition", lastState.position);
          }
        }

        const positionAdvanced = Boolean(
          !lastState || currentState.position > lastState.position
        );
        if (player.playing && !player.paused && currentState.connected && positionAdvanced) {
          player.updateActivity();
        }

        let logMessage = `NyxLink > Node#handleMessage >> Player ${
          player.guildId
        } state updated. CurrentState: ${stringifyWithReplacer(
          currentState
        )}.`;
        let shouldLog = false;

        if (!lastState) {
          shouldLog = true;
          logMessage += ` Initial state: ${stringifyWithReplacer(
            currentState
          )} (skipping all normal logs).`;
        } else {
          if (currentState.connected !== lastState.connected) {
            shouldLog = true;
            logMessage += ` Connection status changed from ${lastState.connected} to ${currentState.connected}.`;
          }

          if (currentState.ping !== -1) {
            if (currentState.ping > 1000 && currentState.ping !== lastState.ping) {
              shouldLog = true;
              logMessage += ` High ping detected: ${currentState.ping}ms.`;
            } else if (
              lastState.ping &&
              lastState.ping !== -1 &&
              Math.abs(currentState.ping - lastState.ping) > 500
            ) {
              shouldLog = true;
              logMessage += ` Significant ping change: ${lastState.ping}ms -> ${currentState.ping}ms.`;
            }
          }

          if (player.playing && player.current) {
            if (currentState.position === 0 && lastState.position !== 0) {
              shouldLog = true;
              logMessage += ` Position reset to 0 while playing.`;
            } else if (
              currentState.position === lastState.position &&
              currentState.position !== 0
            ) {
              shouldLog = true;
              logMessage += ` Position stuck at ${currentState.position}ms while playing.`;
            }
          }
        }

        if (shouldLog) {
          this.manager.emit("debug", logMessage);
        }
        loggedByCase = true;
        player.set("lastState", {
          connected: currentState.connected,
          position: currentState.position,
          ping: currentState.ping,
          time: currentState.time,
        });

        if (currentPluginEvent()) {
          observeActiveRebalanceProgress(player, this, observedTrack, observedTicket, currentState);
        }
        // The public observation must not alter the validated connection state.
        this.manager.emit("playerUpdate", player, player.current ?? null, structuredClone(payload));
        const stillOwnsPlayer = () => currentPluginEvent() && !player.destroyed &&
            player.node === this && this.manager.players.get(player.guildId) === player;
        if (!stillOwnsPlayer()) return;
        player.voice.check(currentState.connected);
        if (stillOwnsPlayer()) player.requestQueuePreload?.();
        break;
      case "event":
        if ((payload as any).type === "WorkerFailedEvent") {
          if (this.backend?.kind === "lavalink") return;
          void this.handleWorkerFailed(payload as WorkerFailedEvent).catch(() => {
            if (!this.destroyed) this.manager.emit("debug", `NyxLink > Worker recovery handler rejected on ${this.identifier}.`);
          });
          loggedByCase = true;
          break;
        }
        if (!player) {
          loggedByCase = true;
          break;
        }
        this.manager.emit(
          "debug",
          `NyxLink > Node <- Player ${
            player.guildId
          } received event. Type: ${
            payload.type
          }.`
        );
        if (!currentPluginEvent() || player.destroyed || player.node !== this || this.manager.players.get(player.guildId) !== player ||
            fencedPlayerEvent && (player !== eventPlayer || player.current !== eventTrack || !eventGuard || eventTicket === undefined || !eventGuard.isCurrent(eventTicket))) return;
        if (filterFence && !filterFence()) return;
        this.handleEvent(player, payload as LavalinkEventPayload);
        loggedByCase = true;
        break;
      default:
        if (!loggedByCase) {
          this.manager.emit(
            "debug",
            `NyxLink > Node <- Received unhandled payload from ${this.identifier}. OP: ${payload.op}.`
          );
        }
        loggedByCase = true;
        break;
    }
   }

  protected handleEvent(player: any, payload: LavalinkEventPayload): void {
    if (player.destroyed || player.node !== this) return;
    // Known Lavalink plugins still receive raw and registered plugin events, but
    // native NodeLink control names must not mutate Lavalink player state.
    if (this.backend?.kind === 'lavalink' && nodeLinkStateEventTypes.has(payload.type)) return;
    if (this.backend?.kind === 'nodelink' && this.isNodeLink && this.backend.version === '3.10.0') {
        const observation = readNodeLinkControlEvent(payload);
        if (observation !== undefined && observation.guildId === player.guildId) {
            const owns = this.failureRecoveryOwner(player);
            const guard = playbackGuard(player), ticket = guard.ticket;
            if (!owns()) return;
            this.manager.emit('nodeLinkControlEvent', player, observation);
            if (!owns() || !guard.isCurrent(ticket)) return;
        }
    }
    const sponsor = readSponsorBlockEvent(payload, this.backend?.kind);
    if (sponsor && sponsor.guildId === player.guildId) {
        this.manager.emit('sponsorBlockEvent', player, sponsor);
        return;
    }
    switch (payload.type) {
        case "TrackStartEvent":
            void this.handleTrackStart(player, payload).catch(() => this.reportFailureRecovery('trackStart'));
            break;
        case "TrackEndEvent":
            void this.handleTrackEnd(player, payload).catch(() => this.reportFailureRecovery('trackEnd'));
            break;
        case "TrackStuckEvent":
            void this.handleTrackStuck(player, payload).catch(() => this.reportFailureRecovery('trackStuck'));
            break;
        case "TrackExceptionEvent":
            void this.handleTrackException(player, payload).catch(() => this.reportFailureRecovery('trackException'));
            break;
        case "MixStartedEvent":
            this.handleMixStarted(player, payload);
            break;
        case "MixEndedEvent":
            this.handleMixEnded(player, payload);
            break;
        case "ConnectionStatusEvent":
            this.handleConnectionStatus(player, payload);
            break;
        case "VolumeChangedEvent":
            this.handleVolumeChanged(player, payload);
            break;
        case "FiltersChangedEvent":
            this.handleFiltersChanged(player, payload);
            break;
        case "SeekEvent":
            this.handleSeek(player, payload);
            break;
        case "PauseEvent":
            this.handlePause(player, payload);
            break;
        case "PlayerCreatedEvent":
            this.handlePlayerCreated(player, payload);
            break;
        case "PlayerDestroyedEvent":
            void this.handlePlayerDestroyed(player, payload).catch(() => this.reportFailureRecovery('remoteDestroy'));
            break;
        case "PlayerReconnectingEvent":
            this.handlePlayerReconnecting(player, payload);
            break;
        case "PlayerConnectedEvent":
            this.handlePlayerConnected(player, payload);
            break;
        case "EternalBoxInfoEvent":
            this.handleEternalBoxInfo(player, payload);
            break;
        case "EternalBoxJumpEvent":
            this.handleEternalBoxJump(player, payload);
            break;
        case "StreamMetadataEvent":
            this.handleStreamMetadata(player, payload);
            break;
        case "LyricsFoundEvent":
            this.handleLyricsFound(player, payload);
            break;
        case "LyricsLineEvent":
            this.handleLyricsLine(player, payload);
            break;
        case "LyricsNotFoundEvent":
            this.handleLyricsNotFound(player, payload);
            break;
        case "WebSocketClosedEvent":
            void this.handleWebSocketClosed(player, payload).catch(() => this.reportFailureRecovery('voiceClose'));
            break;
    }
  }

  private async handleWorkerFailed(payload: WorkerFailedEvent): Promise<void> {
    // Worker failures belong to the reporting node, not every player
    // with a matching guild ID. Validate and deduplicate untrusted input.
    const affectedGuilds = [...new Set(
      (Array.isArray(payload.affectedGuilds) ? payload.affectedGuilds : [])
        .filter((id): id is string => typeof id === "string" && /^[0-9]{17,20}$/.test(id))
    )];
    this.manager.emit("debug", `NyxLink > WorkerFailedEvent on ${this.identifier}: ${affectedGuilds.length} valid guild(s).`);

    const session = this.sessionId;
    const socket = this.socket;
    const generation = this.backendGeneration;
    for (const guildId of affectedGuilds) {
      const player = this.manager.players.get(guildId);
      if (!player) continue;
      const guard = playbackGuard(player);
      const ticket = guard.ticket;
      const active = () =>
        !this.destroyed && this.connected && !this.manager.destroyed &&
        this.sessionId === session && this.socket === socket && this.backendGeneration === generation &&
        !player.destroyed && this.manager.players.get(guildId) === player &&
        player.node === this && guard.isCurrent(ticket);
      if (!active()) continue;

      if (player.get("voiceCloseRecoveryInProgress")) {
        this.manager.emit("debug", `NyxLink > Worker recovery already active for ${guildId}.`);
        continue;
      }

      await recoverVoicePlayer(this, player, active, {
        label: 'Worker', destroyReason: 'Worker failed recovery failed',
      });
    }
  }

  private async handleTrackStart(player: any, payload: TrackStartEvent): Promise<void> {
    const incoming = payload.track ?? player.current?.toJSON?.();
    if (!incoming) return;
    const attempts = playbackAttempt(player);
    const started = attempts.start(this, incoming);
    if (!started) return;
    const trackData = attempts.clean(incoming);
    if (started === 'preloaded') {
      player.consumePreloadedTrack();
      player.current = new (Structure.get("Track"))(trackData, trackData.userData?.requester ?? player.current?.requester, undefined, this.manager.options.trackPartial ?? []);
      player.current.backend = this.backend?.kind;
      player.updateData('current', serializeActiveTrack(player));
    }
    const trackTitle = trackData?.info?.title ?? player.current?.title ?? "Unknown";
    this.manager.emit("debug", `NyxLink > Node#handleTrackStart >> Track started for player ${player.guildId}: "${trackTitle}".`);
    
    player.playing = true;
    const restoring = attempts.isRestoring();
    if (!restoring) player.paused = false;
    player.updateActivity();
    player.set("lastKnownPosition", null);
    
    if (player.current && !restoring) {
        player.set("lastState", undefined);
        // play/replay initializes its own position; TrackStart may arrive
        // after the PATCH or a seek. Do not reset the acknowledged position.
        player.lastPosition = player.current.position ?? 0;
        player.lastPositionTime = Date.now();
    }
    
    const reconnectAttempts = player.get("reconnectAttempts");
    if (reconnectAttempts && reconnectAttempts > 0) {
        this.manager.emit("debug", `NyxLink > Node#handleTrackStart >> Player ${player.guildId} successfully recovered after ${reconnectAttempts} reconnect attempts.`);
        player.set("reconnectAttempts", 0);
    }

    this.manager.emit("debug", `NyxLink > Node#handleTrackStart >> Resetting player state (stuckCount, exceptionCount, isResuming) for player ${player.guildId}.`);
    player.set("stuckCount", 0);
    player.set("exceptionCount", 0);
    player.isResuming = false;
    
    if (!trackData) {
        this.manager.emit("debug", `NyxLink > Node#handleTrackStart >> Missing track data for player ${player.guildId}.`);
        return;
    }

    if (player.current && (!trackData.userData || Object.keys(trackData.userData).length === 0)) {
        trackData.userData = player.current.userData;
    }

    const trackForEvent = new (Structure.get("Track"))(trackData, player.current?.requester, undefined, this.manager.options.trackPartial ?? []);
    // A synchronous trackStart listener can replace the session, player or playback intent.
    // Never enqueue follow-up work for the event's previous owner.
    const session = this.sessionId;
    const socket = this.socket;
    const generation = this.backendGeneration;
    const backend = this.backend;
    const guard = playbackGuard(player);
    const ticket = guard.ticket;
    const quality = payload.playingQuality;
    if (this.backend?.kind === 'nodelink' && (quality === null ||
        typeof quality === 'number' && Number.isSafeInteger(quality) && quality > 0)) {
      this.manager.emit("trackStart", player, trackForEvent, { playingQuality: quality });
    } else {
      this.manager.emit("trackStart", player, trackForEvent);
    }
    if (!this.destroyed && !this.manager.destroyed && !player.destroyed &&
        this.sessionId === session && this.socket === socket && this.backendGeneration === generation &&
        this.backend === backend && player.node === this &&
        this.manager.players.get(player.guildId) === player && guard.isCurrent(ticket)) {
      player.requestQueuePreload?.();
    }
  }

  private async handleTrackEnd(player: any, payload: TrackEndEvent): Promise<void> {
    const { reason } = payload;
    // Unknown future reasons remain observable through nodeRaw but must not
    // advance the queue or trigger autoplay without reviewed semantics.
    if (!['finished','loadFailed','stopped','replaced','cleanup','gapless','crossfading'].includes(reason)) return;
    const isCrossfadeTransition = reason === "crossfading";
    const isGaplessTransition = reason === "gapless";
    if (reason === "replaced") {
      return;
    }

    const incoming = payload.track ?? player.current?.toJSON?.();
    if (!incoming || !playbackAttempt(player).end(this, incoming)) return;
    const trackData = playbackAttempt(player).clean(incoming);
    if (trackData && player.current && (!trackData.userData || Object.keys(trackData.userData).length === 0)) {
        trackData.userData = player.current.userData;
    }
    const trackForEvent = trackData
        ? new (Structure.get("Track"))(trackData, player.current?.requester, undefined, this.manager.options.trackPartial ?? [])
        : player.current;
    const intent = playbackGuard(player).ticket;
    // Crossfade and gapless are server-managed transitions, not an idle
    // player. Preserve playing, pause and last-known position until the
    // destination TrackStart or subsequent playerUpdate confirms new state.
    if (!isCrossfadeTransition && !isGaplessTransition) {
      player.playing = false;
      player.paused = false;
      player.updateActivity();
      player.set("lastKnownPosition", null);

      player.set("isBackPlay", false);
    }
    
    if (trackForEvent) {
        try { this.manager.emit("trackEnd", player, trackForEvent, reason, payload); }
        catch (error) {
            try { this.manager.emit('nodeError', this, error instanceof Error ? error : new Error(String(error))); }
            catch { /* a consumer observer must not prevent terminal playback handling */ }
        }
    } else {
        this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Missing track data for player ${player.guildId}.`);
    }

    if (player.destroyed) {
      this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Player ${player.guildId} is destroyed, skipping end handling.`);
      return;
    }

    if (!playbackGuard(player).isCurrent(intent)) return;

    if (isCrossfadeTransition || isGaplessTransition) {
      this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Track ended due to ${reason} for player ${player.guildId}. Skipping queue/autoplay logic.`);
      return;
    }

    if (reason === "loadFailed") {
        const trackHandling = this.manager.options.trackHandling;
        const trackToRetry = player.current;

        if (trackHandling?.retryFailedTracks && trackToRetry) {
            const maxRetries = trackHandling.maxRetryAttempts ?? 3;
            if (trackToRetry.retries < maxRetries) {
                trackToRetry.retries++;
                this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Track failed to load. Retrying... (Attempt ${trackToRetry.retries}/${maxRetries}) for player ${player.guildId}.`);
                player.queue.unshiftForPlayback(trackToRetry);
                await player.play();
                return;
            }
             this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Track failed to load after ${maxRetries} attempts for player ${player.guildId}.`);
        }
    }

    // Lavalink marks both reasons as terminal: neither may start the next track.
    if (reason === "stopped" || reason === "cleanup") {
      this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Track was ${reason}, skipping queue logic for player ${player.guildId}.`);
      return;
    }

    // Looping is for normally completed songs. A failed load must respect
    // the bounded retry policy above; otherwise track/queue loop can replay a
    // permanently unavailable source forever, even after retries are exhausted.
    if (reason === "finished" && player.loop === "track" && player.current && player.loopCount !== 0) {
      if (player.loopCount !== undefined) {
        player.setLoop('track', player.loopCount - 1);
        if (player.destroyed || !playbackGuard(player).isCurrent(intent)) return;
      }
      this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Replaying looped track for player ${player.guildId}.`);
      // A raw backend PATCH bypasses replay's acknowledged state transition:
      // after TrackEnd the local player would remain stopped and retain its
      // old position. Reuse the normal, history-safe replay command instead.
      // A failed restart leaves the original track and any manual queue
      // intact. Do not send another play command here: replay itself advances
      // the playback guard and a newer user command may already supersede it.
      await player.replay();
      return;
    }

    if (reason === "finished" && player.loop === "queue" && player.current && player.loopCount !== 0) {
      this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Player ${player.guildId} is in queue loop mode. Adding current track to the end of the queue: ${player.current.title}.`);
      // A completed song in queue-loop needs a new playback entry. The
      // original Track may also enter history; sharing the same instance
      // would allow later seeks and retries to mutate that history entry.
      const loopTrack = player.current.clone();
      loopTrack.position = 0;
      const before = player.queue.size;
      player.queue.add(loopTrack);
      if (player.queue.size > before && player.loopCount !== undefined) {
        player.setLoop('queue', player.loopCount - 1);
        if (player.destroyed || !playbackGuard(player).isCurrent(intent)) return;
      }
      this.manager.emit("debug", `NyxLink > Node#handleTrackEnd << Queue size is now ${player.queue.size}.`);
    }
    
    if (player.queue.size > 0) {
      this.manager.emit("debug", `NyxLink > Node#handleTrackEnd -> Playing next track from queue for player ${player.guildId} (${player.queue.size} tracks remaining).`);
      await player.play();
      return;
    }

    this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> Queue is empty for player ${player.guildId}. Proceeding to autoplay check.`);
    if (player.autoPlay && trackForEvent) {
        this.manager.emit("debug", `NyxLink > Node#handleTrackEnd -> Attempting autoPlay for player ${player.guildId}. Previous track: ${trackForEvent.title}.`);
        const autoplay = this.handleAutoPlay(player, trackForEvent);
        const ticket = playbackGuard(player).ticket;
        const automaticTicket = playbackGuard(player).automaticTicket;
        const autoplayed = await autoplay;
        if (!playbackGuard(player).isCurrent(ticket) && !autoplayed) return;
        // Disabling autoplay cancels only recommendation work, not the
        // terminal queue transition. A newer playback intent remains fenced.
        if (!playbackGuard(player).isAutoCurrent(automaticTicket) && !autoplayed && player.autoPlay) return;
        if (!autoplayed && player.playing && player.current?.encoded !== trackForEvent?.encoded) return;
        
        if (autoplayed) {
            this.manager.emit("debug", `NyxLink > Node#handleTrackEnd << AutoPlay was successful for player ${player.guildId}.`);
            return;
        }
        
        this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> AutoPlay failed for player ${player.guildId}.`);
    } else if (player.autoPlay) {
        this.manager.emit("debug", `NyxLink > Node#handleTrackEnd >> AutoPlay skipped for player ${player.guildId} due to missing previous track data.`);
    }

    // A user may have queued a track while the recommendation lookup was pending.
    if (player.queue.size > 0) {
      await player.play();
      return;
    }
    await this.handleQueueEnd(player, trackForEvent, intent);
  }

  private reportFailureRecovery(kind: string): void {
    try { if (!this.destroyed) this.manager.emit('debug', `NyxLink > ${kind} recovery rejected on ${this.identifier}.`); }
    catch { /* observers must not create a second unhandled rejection */ }
  }

  /** Capture node/session and player ownership separately from the playback ticket. */
  private failureRecoveryOwner(player: Player): () => boolean {
    const session = this.sessionId, socket = this.socket, generation = this.backendGeneration, backend = this.backend;
    const registered = this.manager.nodes.nodes.get(this.identifier);
    return () => !this.destroyed && !this.manager.destroyed && this.connected &&
      this.sessionId === session && this.socket === socket && this.backendGeneration === generation &&
      this.backend === backend && this.manager.nodes.nodes.get(this.identifier) === registered &&
      !player.destroyed && player.node === this && this.manager.players.get(player.guildId) === player;
  }

  private matchesFailureTrack(player: Player, payload: TrackStuckEvent | TrackExceptionEvent): boolean {
    if (payload.guildId !== undefined && payload.guildId !== player.guildId) return false;
    if (payload.track === null && player.current) return false;
    return !payload.track || playbackAttempt(player).matchesObservation(this, payload.track);
  }

  /** stop() creates its own ticket; a later play must not receive this old queueEnd. */
  private async stopFailedTrack(player: Player, track: Track, owns: () => boolean): Promise<void> {
    const guard = playbackGuard(player);
    const stopping = player.stop();
    const ticket = guard.ticket;
    await stopping;
    if (owns() && guard.isCurrent(ticket) && !player.current && !player.playing && player.queue.size === 0)
      this.manager.emit('queueEnd', player, track);
  }

  private async handleTrackStuck(player: Player, payload: TrackStuckEvent): Promise<void> {
    const owns = this.failureRecoveryOwner(player);
    if (!validTrackStuck(payload) || !owns() || !this.matchesFailureTrack(player, payload)) return;
    const track = player.current;
    const guard = playbackGuard(player), ticket = guard.ticket;
    const unchanged = () => owns() && player.current === track && guard.isCurrent(ticket);
    const thresholdMs = payload.thresholdMs;
    this.manager.emit('debug', `NyxLink > Node > Track stuck for guild ${player.guildId}; threshold ${thresholdMs}ms.`);
    if (!unchanged()) return;
    // Preserve legacy observation, including idle events; they cannot trigger recovery.
    this.manager.emit('trackStuck', player, track as Track, thresholdMs, payload);
    if (!track || !unchanged() || track.duration === -1) return;

    if (this.manager.options.trackHandling?.skipStuckTracks) {
      await player.skip();
      return;
    }

    const stuckCount = (player.get<number>('stuckCount') || 0) + 1;
    if (!unchanged()) return;
    player.set('stuckCount', stuckCount);
    if (stuckCount >= 3) {
      player.set('stuckCount', 0);
      if (player.queue.size > 0) await player.skip();
      else await this.stopFailedTrack(player, track, owns);
      return;
    }

    try {
      await player.seek((track.position || 0) + 1000);
    } catch {
      if (unchanged()) await player.restart();
    }
  }

  private async handleTrackException(player: Player, payload: TrackExceptionEvent): Promise<void> {
    const owns = this.failureRecoveryOwner(player);
    if (!validTrackException(payload) || !owns() || !this.matchesFailureTrack(player, payload)) return;
    const track = player.current;
    const guard = playbackGuard(player), ticket = guard.ticket;
    const unchanged = () => owns() && player.current === track && guard.isCurrent(ticket);
    const exception = payload.exception;
    // Policy uses the validated wire value, not a listener's mutation of the raw event.
    const severity = exception.severity;
    this.manager.emit('debug', `NyxLink > Node > Track exception for guild ${player.guildId}; severity ${severity}.`);
    if (!unchanged()) return;
    this.manager.emit('trackException', player, track as Track, exception, payload);
    if (!track || !unchanged()) return;

    if (this.manager.options.trackHandling?.autoSkipOnError) {
      await player.skip();
      return;
    }
    const exceptionCount = (player.get<number>('exceptionCount') || 0) + 1;
    player.set('exceptionCount', exceptionCount);
    if (severity === 'fault' || severity === 'suspicious' && exceptionCount >= 2 || exceptionCount >= 3) {
      // Reset before the command can yield to avoid changing counters on a replacement.
      player.set('exceptionCount', 0);
      if (player.queue.size > 0) await player.skip();
      else await this.stopFailedTrack(player, track, owns);
    }
  }

  private handleMixStarted(player: any, payload: MixStartedEvent): void {
    const trackData = payload.track;
    try {
        requireMixId(payload.mixId);
        requireMixVolume(payload.volume);
        validateTrackResponse(trackData, 'mix start event');
    } catch {
        this.manager.emit('debug', `NyxLink > Node > Rejected invalid mix start event from ${this.identifier}.`);
        return;
    }
    const mixTrack = new (Structure.get("Track"))(trackData, trackData?.userData?.requester, undefined, this.manager.options.trackPartial ?? []);
    this.manager.emit("mixStart", player, payload.mixId, mixTrack, payload.volume, payload);
  }

  private handleMixEnded(player: any, payload: MixEndedEvent): void {
    try { requireMixId(payload.mixId); } catch { return; }
    if (typeof payload.reason !== 'string') return;
    this.manager.emit("mixEnd", player, payload.mixId, payload.reason, payload);
  }

  private handleConnectionStatus(player: any, payload: ConnectionStatusEvent): void {
    const statusValue = payload.status ?? payload.connected;
    let connected: boolean | undefined;
    if (typeof statusValue === "string") {
      const normalized = statusValue.toLowerCase();
      if (normalized === "connected" || normalized === "disconnected") connected = normalized === "connected";
    } else if (typeof statusValue === "boolean") {
      connected = statusValue;
    }
    // Transitional, malformed and conflicting statuses are observations only.
    if (typeof payload.connected === "boolean" && typeof connected === "boolean" && payload.connected !== connected) connected = undefined;

    if (typeof connected === "boolean") {
      player.connected = connected;
      player.voice.check(connected);
      if (connected) {
        this.manager.emit("playerConnected", player, payload);
      } else {
        this.manager.emit("playerDisconnected", player);
      }
    }

    this.manager.emit("playerConnectionStatus", player, statusValue, payload);
  }

  private handleVolumeChanged(player: any, payload: VolumeChangedEvent): void {
    if (typeof payload.volume === "number" && Number.isFinite(payload.volume) && payload.volume >= 0 && payload.volume <= 1000) {
      const oldVolume = player.volume;
      player.volume = payload.volume;
      player.updateData("volume", player.volume);
      this.manager.emit("playerChangedVolume", player, oldVolume, player.volume);
    }
  }

  private handleFiltersChanged(player: Player, payload: FiltersChangedEvent): void {
    if (!filterEventAllowed(player)) return;
    const filtersPayload = projectFilterEvent(payload.filters);
    if (!filtersPayload) return;
    if (Object.keys(filtersPayload).length) {
      Object.assign(player.filters, filtersPayload);
      void player.updateData("filters", player.filters.toJSON());
    }
    this.manager.emit("filtersUpdate", player, player.filters);
  }

  private handleSeek(player: any, payload: SeekEvent): void {
    if (typeof payload.position !== "number" || !Number.isFinite(payload.position) || payload.position < 0) return;
    clearActiveRebalanceProgress(player);
    if (player.current) {
      player.current.position = payload.position;
      player.set("lastKnownPosition", null);
      player.set("lastState", undefined);
      player.lastPosition = payload.position;
      player.lastPositionTime = Date.now();
      player.stuckDetectionCount = 0;
      player.updateActivity();
      player.updateData("current.position", payload.position);
    }
    this.manager.emit("playerSeek", player, payload.position, payload);
  }

  private handlePause(player: any, payload: PauseEvent): void {
    if (typeof payload.paused !== "boolean") return;
    clearActiveRebalanceProgress(player);
    player.paused = payload.paused;
    player.updateData("paused", player.paused);
    player.updateActivity();
    this.manager.emit("playerPause", player, payload.paused, payload);
  }

  private handlePlayerCreated(player: any, payload: PlayerCreatedEvent): void {
    this.manager.emit("playerCreated", player, payload);
  }

  private async handlePlayerDestroyed(player: any, payload: PlayerDestroyedEvent): Promise<void> {
    const owns = this.failureRecoveryOwner(player);
    const guard = playbackGuard(player), ticket = guard.ticket;
    this.manager.emit("playerDestroyed", player, payload);
    if (owns() && guard.isCurrent(ticket)) {
      await player.destroy("Remote player destroyed");
    }
  }

  private handlePlayerReconnecting(player: any, payload: PlayerReconnectingEvent): void {
    player.isResuming = true;
    this.manager.emit("playerReconnect", player, payload.reason);
  }

  private handlePlayerConnected(player: any, payload: PlayerConnectedEvent): void {
    player.isResuming = false;
    player.connected = true;
    this.manager.emit("playerConnected", player, payload);
  }

  private emitStreamObservation(player: Player, payload: EternalBoxInfoEvent | EternalBoxJumpEvent | StreamMetadataEvent,
    legacy: 'eternalBoxInfo' | 'eternalBoxJump' | 'streamMetadata'): void {
    const backend = this.backend, session = this.sessionId, socket = this.socket, generation = this.backendGeneration;
    const guard = playbackGuard(player), ticket = guard.ticket, track = player.current;
    const observation = backend?.kind === 'nodelink' ? readNodeLinkStreamEvent(payload) : undefined;
    const matches = observation?.guildId === player.guildId && payload.track &&
      playbackAttempt(player).matchesObservation(this, payload.track);
    this.manager.emit(legacy, player, payload);
    if (!observation || !matches || this.destroyed || this.manager.destroyed || this.backend !== backend ||
      this.sessionId !== session || this.socket !== socket || this.backendGeneration !== generation ||
      player.destroyed || player.node !== this || this.manager.players.get(player.guildId) !== player ||
      !guard.isCurrent(ticket) || player.current !== track) return;
    this.manager.emit('nodeLinkStreamEvent', player, observation);
  }

  private handleEternalBoxInfo(player: any, payload: EternalBoxInfoEvent): void {
    this.emitStreamObservation(player, payload, "eternalBoxInfo");
  }

  private handleEternalBoxJump(player: any, payload: EternalBoxJumpEvent): void {
    this.emitStreamObservation(player, payload, "eternalBoxJump");
  }

  private handleStreamMetadata(player: any, payload: StreamMetadataEvent): void {
    this.emitStreamObservation(player, payload, "streamMetadata");
  }

  private emitLyricsObservation(player: Player, payload: LyricsFoundEvent | LyricsLineEvent | LyricsNotFoundEvent,
    legacy: 'lyricsFound' | 'lyricsLine' | 'lyricsNotFound'): void {
    const backend = this.backend;
    const owns = this.failureRecoveryOwner(player);
    const guard = playbackGuard(player), ticket = guard.ticket, track = player.current;
    const native = backend?.kind === 'nodelink' ? readNodeLinkLyricsEvent(payload) : undefined;
    const lava = backend?.kind === 'lavalink' && hasLavaLyricsPlugin(backend.plugins) ? readLavaLyricsEvent(payload) : undefined;
    this.manager.emit(legacy, player, payload);
    if (!owns() || !guard.isCurrent(ticket) || player.current !== track) return;
    if (native !== undefined && native.guildId === player.guildId) this.manager.emit('nodeLinkLyricsEvent', player, native);
    if (lava !== undefined && lava.guildId === player.guildId) this.manager.emit('lavaLyricsEvent', player, lava);
  }

  private handleLyricsFound(player: any, payload: LyricsFoundEvent): void {
    this.emitLyricsObservation(player, payload, 'lyricsFound');
  }

  private handleLyricsLine(player: any, payload: LyricsLineEvent): void {
    this.emitLyricsObservation(player, payload, 'lyricsLine');
  }

  private handleLyricsNotFound(player: any, payload: LyricsNotFoundEvent): void {
    this.emitLyricsObservation(player, payload, 'lyricsNotFound');
  }

  /** @internal Cancel delayed recovery work when a player changes lifecycle. */
  public cancelVoiceReconnect(player: Player): void {
    const pending = this.voiceReconnectTimers.get(player);
    if (pending !== undefined) clearTimeout(pending.timer);
    this.voiceReconnectTimers.delete(player);
  }

  private clearVoiceReconnects(): void {
    for (const pending of this.voiceReconnectTimers.values()) clearTimeout(pending.timer);
    this.voiceReconnectTimers.clear();
  }


  /**
   * Voice close 4022/5001 recovery can outlive its reporting node, player,
   * session or user playback intent. Fence each awaited operation to prevent
   * a stale callback from reconnecting or destroying newer playback.
   */
  private async recoverSpecialVoiceClose(player: Player, code: 4022 | 5001): Promise<void> {
    const guard = playbackGuard(player);
    const ticket = guard.ticket;
    const owns = this.failureRecoveryOwner(player);
    const channel = player.voiceChannelId;
    const active = () => owns() && guard.isCurrent(ticket) && player.voiceChannelId === channel;
    await recoverVoicePlayer(this, player, active, {
      label: `Voice close ${code}`, resetReconnectAttempts: true,
      destroyReason: code === 4022 ? 'Voice close 4022 recovery failed' : 'Worker failed (5001) recovery failed',
    });
  }

  private async handleWebSocketClosed(player: any, payload: WebSocketClosedEvent): Promise<void> {
    if (!validVoiceClose(payload) || payload.guildId !== undefined && payload.guildId !== player.guildId) return;
    const { code, reason, byRemote } = payload;
    const owns = this.failureRecoveryOwner(player);
    const guard = playbackGuard(player), ticket = guard.ticket, channel = player.voiceChannelId;
    const active = () => owns() && guard.isCurrent(ticket) && player.voiceChannelId === channel;
    const voiceSession = player.voice.sessionId, endpoint = player.voice.endpoint, token = player.voice.token;
    const waiting = () => active() && player.voice.sessionId === voiceSession && player.voice.endpoint === endpoint &&
      player.voice.token === token;

    if (!active()) return;
    if (player.get("voiceCloseRecoveryInProgress")) {
        this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed >> Voice-close recovery already in progress for player ${player.guildId}, skipping event.`);
        return;
    }

    this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed >> WebSocket closed for player ${player.guildId}. Code: ${code}, By Remote: ${byRemote}.`);

    if (!waiting()) return;
    const isMoveCloseCode = code === 4014 || code === 4022;
    if (isMoveCloseCode && (player.voice.isMoving || player.voice.wasRecentlyMoved())) {
        this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed >> Ignoring WebSocket close (${code}) for player ${player.guildId} due to channel move.`);
        return;
    }

    if (code === 4022 || (code === 5001 && this.isNodeLink)) {
      await this.recoverSpecialVoiceClose(player, code);
      return;
    }

    if (player.isResuming) {
        this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed >> Player ${player.guildId} is resuming, ignoring WebSocket close event.`);
        return;
    }

    const fatalCodes = [4004, 4015];
    if (fatalCodes.includes(code)) {
        this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed >> Fatal close code ${code} for player ${player.guildId}, destroying player.`);
        if (!waiting()) return;
        this.manager.emit("socketClosed", player, code, reason, byRemote, payload);
        if (waiting()) await player.destroy(`WebSocket closed with fatal code: ${code}`);
        return;
    }

    const voiceOptions = this.manager.options.voiceConnection;
    if (!voiceOptions?.autoReconnect || !player.get("userInitiatedConnect")) {
        this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed >> Auto-reconnect skipped for player ${player.guildId}. (Enabled: ${voiceOptions?.autoReconnect}, UserInitiated: ${player.get("userInitiatedConnect")})`);
        if (waiting() && !player.get("userInitiatedConnect")) await player.destroy("Disconnected by user/kick");
        return;
    }

    const pending = this.voiceReconnectTimers.get(player);
    if (pending?.waiting()) return;
    if (pending) this.cancelVoiceReconnect(player);
    const reconnectAttempts = (player.get("wsReconnectAttempts") || 0) + 1;
    const maxReconnectAttempts = voiceOptions.maxReconnectAttempts ?? 5;

    if (reconnectAttempts > maxReconnectAttempts) {
        this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed >> Max reconnect attempts reached (${maxReconnectAttempts}) for player ${player.guildId}.`);
        if (!waiting()) return;
        this.manager.emit("socketClosed", player, code, reason, byRemote, payload);
        if (waiting()) await player.destroy("Max reconnect attempts reached");
        return;
    }

    this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed -> Attempting reconnect ${reconnectAttempts}/${maxReconnectAttempts} for player ${player.guildId}.`);

    const reconnectDelay = voiceOptions.reconnectDelay ?? 5000;
    this.manager.emit("debug", `NyxLink > Node#handleWebSocketClosed -> Reconnect scheduled in ${reconnectDelay}ms for player ${player.guildId}.`);

    if (!waiting() || !player.get("userInitiatedConnect")) return;
    player.set("wsReconnectAttempts", reconnectAttempts);
    const reconnectActive = () => active() && Boolean(player.get("userInitiatedConnect"));
    const timer = setTimeout(() => {
        if (this.voiceReconnectTimers.get(player)?.timer !== timer) return;
        this.voiceReconnectTimers.delete(player);
        if (!waiting() || !reconnectActive() || player.get("voiceCloseRecoveryInProgress")) return;
        const recover = async () => {
            player.set("voiceCloseRecoveryInProgress", true);
            try {
                if (player.playing && player.current) {
                    if (!await player.restart({ destroyOnFailure: false })) throw new Error("Player restart was not acknowledged");
                } else {
                    await player.connect();
                }
                if (!reconnectActive()) return;
                this.manager.emit("debug", `NyxLink > Node > Voice recovery finished for player ${player.guildId}.`);
                if (reconnectActive()) player.set("wsReconnectAttempts", 0);
            } catch (error) {
                if (!reconnectActive()) return;
                this.manager.emit("debug", `NyxLink > Node > Reconnect attempt ${reconnectAttempts} failed: ${(error as Error).message}`);
                if (reconnectActive() && reconnectAttempts >= maxReconnectAttempts) {
                    this.manager.emit("socketClosed", player, code, reason, byRemote, payload);
                    if (reconnectActive()) await player.destroy("All reconnect attempts exhausted");
                }
            } finally {
                player.set("voiceCloseRecoveryInProgress", false);
            }
        };
        void recover().catch(() => this.reportFailureRecovery('voiceClose'));
    }, reconnectDelay);
    timer.unref?.();
    this.voiceReconnectTimers.set(player, { timer, waiting: () => waiting() && reconnectActive() });
  }

  public async updateRecommendations(player: any, track: Track = player.current): Promise<void> {
    return RecommendationResolver.update(this, player, track);
  }

  public async handleAutoPlay(player: any, previousTrack: any): Promise<boolean> {
    return AutoPlayManager.play(this, player, previousTrack);
  }

  private async handleQueueEnd(player: any, lastTrack: any, ticket = playbackGuard(player).ticket): Promise<void> {
    // TrackEnd may have awaited autoplay; preserve its original playback generation.
    if (player.destroyed || player.node !== this || player.queue.size > 0 || player.playing ||
        !playbackGuard(player).isCurrent(ticket)) return;
    this.manager.emit("debug", `NyxLink > Node#handleQueueEnd >> Queue ended for player ${player.guildId}. LastTrack: ${lastTrack?.title || "None"}.`);

    player.current = null;
    player.playing = false;
    player.paused = false;
    void player.updateData("current", null);
    void player.updateData("playing", false);
    void player.updateData("paused", false);
    this.manager.emit("debug", `NyxLink > Node#handleQueueEnd >> Player state updated for guild ${player.guildId}.`);

    this.manager.emit("queueEnd", player, lastTrack);
    // A queueEnd listener can synchronously start a new play or queue more tracks.
    // Never auto-leave a player that is no longer idle.
    const stillIdle = () => !player.destroyed && player.node === this &&
        playbackGuard(player).isCurrent(ticket) && !player.playing &&
        player.current === null && player.queue.size === 0;
    if (player.autoLeave && stillIdle()) {
        this.manager.emit("autoLeaved", player, lastTrack);
        if (!stillIdle()) return;
        this.manager.emit("debug", `NyxLink > Node#handleQueueEnd -> AutoLeave enabled, destroying player ${player.guildId}.`);
        await player.destroy("AutoLeave enabled");
    }
  }

  protected error({ error }: { error: unknown }): void {
    if (error && typeof error === 'object' && 'statusCode' in error && (error.statusCode === 401 || error.statusCode === 403)) this.authenticationFailed = true;
    const failure = error instanceof Error ? error : new Error(String(error));
    this.manager.emit("debug", `NyxLink > Node > Error on node ${this.identifier}: ${failure.message}`);
    this.manager.emit("nodeError", this, failure);
  }

  public async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.connected = false;
    this.clearVoiceReconnects();
    if (this.readyTimeout) clearTimeout(this.readyTimeout);
    this.readyTimeout = undefined;
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = undefined;
    this.cancelResumeWindow();
    this.resetResumeUpdateState();
    this.invalidateBackendRefresh();
    this.clearBackendMetadata();
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.setState(NodeState.DESTROYED);
    this.manager.emit('nodeDestroy', this.identifier);
  }

  private _resumePlayers(): Promise<void> {
    if (this.recoveryInProgress) return Promise.resolve();
    return resumeSessionPlayers(this);
  }
}
