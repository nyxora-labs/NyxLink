# NyxLink API guide

This guide describes the development API implemented in the source tree. The generated `dist/index.d.ts` and its re-exported declarations are the exact signature reference after `pnpm run build`. Examples are compiled from the installed tarball by `pnpm run test:package`; a historical green CI run does not certify this working tree.

The [generated public API reference](api-generated.md) lists every root export and its public/protected declaration signatures. `pnpm run docs:api` regenerates it; CI checks that it matches the built declarations.

## Manager and Discord integration

`new Manager({ nodes, send?, options? })` creates a client without logging output, HTTP metrics listeners or Discord login. Configure a connector through `manager.use(...)` or an application-owned gateway sender. `init(clientId)` is asynchronous, requires a Discord snowflake string and initializes storage/nodes; `packetUpdate(packet)` accepts the supported Discord gateway voice packets. The SDK does not contain a bot command router, music website or Discord voice encoder.

| Member | Behavior |
| --- | --- |
| `manager.nodes` | NodeManager: configured nodes, selection, inventories, drain/eject |
| `manager.players` | PlayerManager: create/get/restore/destroy players |
| `manager.search(query)` | Validated SearchResult with deadline, AbortSignal, optional resolver/cache/fallback |
| `manager.decodeTrack(encoded)` / `encodeTrack(info)` | Client track codec; does not extract or stream source audio |
| `manager.useGuildLeases(options)` | Explicit Redis guild ownership before any players are created |
| `manager.startPrivateMetricsServer(options)` | Starts a private loopback service only when called |
| `manager.useExtension(extension, options?)` | Optional typed event extension lifecycle; returns an async disposer |
| `manager.removeExtension(name)` | Removes/aborts a registered extension |
| `manager.detachLogger()` | Detaches manager logging observers; does not close the host-owned output pipeline |
| `manager.shutdown()` | Terminal idempotent cleanup; attempts all resources and aggregates failures |

`manager.on(event, listener)` returns an unsubscribe function. `IManagerEvents` is the event signature inventory: node connection/readiness/errors, track/queue activity, player lifecycle and commands, source health, recovery/failover, guild ownership and extension errors. Raw payload events are a compatibility boundary, not automatic privacy-safe telemetry; avoid persisting them indiscriminately.

## Players and music

`manager.players.create(config)` creates a local Player on an eligible node. `restore(config)` restores according to the persisted session policy. `createOwned`/`restoreOwned` are asynchronous ownership-aware variants when Redis leases are explicitly enabled. `get`, `has`, `all`, `filter`, `find`, `destroy`, `clear` and `destroyAll` operate on this manager's registry.

| Player API | Semantics / important result |
| --- | --- |
| `connect(options?)`, `disconnect()` | Application gateway/voice handshake lifecycle |
| `play(trackOrOptions?)` | Resolves/prepares before consuming the selected queue entry; inspect returned boolean |
| `pause()`, `resume()`, `stop()` | Serialized playback commands; await completion |
| `seek(position)` | Position in milliseconds; local state is committed after backend acknowledgement |
| `skip(index?)`, `back()`, `replay()` | Queue/history/repetition commands with rollback and intent guards |
| `setVolume(volume)` | Existing synchronous optimistic API; does not prove remote acknowledgement |
| `setVolumeAsync(volume)` | Awaited confirmed volume update |
| `setLoop(...)`, `setAutoPlay(...)`, `setAutoLeave(...)` | Application policies; not server guarantees |
| `filters` | Typed filter controller; backend capabilities still apply |
| `updatePlayer(payload, noReplace?)` | Advanced typed raw player update, with backend extension admission |
| `updateVoice(voice)` | Advanced voice-state boundary; never log the payload |
| `exportSnapshot()` | Detached versioned player snapshot |
| `transferNode(...)`, `restart(...)`, `softRestart(...)` | Inspect result; a failed/cancelled operation is not recovery success |
| `destroy(reason?)` | Idempotent local/backend teardown |

Queue methods include `add`, `insert`, `get`, `remove`, `shift`, `unshift`, `pop`, `clear`, `shuffle`, range operations, deduplication, sorting, move and duplicate. Positions are zero-based. `add`/`insert` validate serializable entries before mutation. Duplication creates independent tracks/metadata. Avoid directly mutating the compatibility `queue.tracks` array when command methods can preserve invariants.

Track optional projected properties depend on `trackPartial`; use `track.getInfo()` for complete retained wire metadata. TrackCodec serializes snapshots, TrackResolver resolves on the destination backend and Track.clone isolates mutable metadata. An encoded track's existence is not proof that its source works on every node.

Destination metadata fallback is **opt-in** via `options.search.trackResolution` and accepts allowed search sources, a minimum similarity score, duration tolerance, a per-response candidate limit and an optional `timeoutMs` (1–60,000; 10,000 by default). The total timeout is **shared across all source/ISRC/title queries**, not reset per source. `TrackResolver.resolve(track, target, source?, signal?)` accepts an optional cancellation signal. Normal playback, queue-preload and migration now propagate their current intent signal, so an obsolete HTTP lookup can be cancelled on a newer play/stop/transfer request. All destination URL lookups have their own 10-second deadline; the metadata fallback separately has one cumulative deadline for all source attempts. NyxLink bounds the caller's wait even if an injected REST adapter ignores abort, and consumes late promise rejections, but cannot guarantee that a non-cooperative transport has actually stopped network work. Session/node identity changes invalidate late destination encodings. Contradictory valid ISRCs are never treated as the same recording. Metadata source selection and returned encodings respect `options.sources.disabledSources`; backend `error` responses, rejected authorization/rate limits, and malformed URI responses **do not** silently fall through to alternative metadata providers. Actual HTTP transport cancellation remains best-effort for application-injected backends. A metadata match is not proof of audible playback.

## Nodes, compatibility and recovery

Only Lavalink v4 and NodeLink are supported backend families. `manager.nodes.findNode(options)` selects according to readiness and explicit constraints; `getBackendInventory()` returns detached evidence, not credentials. A capability can be advertised, observed, unknown or unavailable. Inspect actual availability rather than assuming all NodeLink features or Lavalink plugins exist.

Optional `scoreWeights` combine measured costs (latency costs require a correlated WebSocket pong on the current socket, no older than `maxLatencyAgeMs`, default 65,000 ms; unmeasured/stale RTT is unknown, not zero), and `preferredNode`/`minimumScoreImprovement` provide caller-scoped hysteresis after eligibility and preferences. See [node selection](node-selection.md) and the compiled `examples/node-selection.ts` recipe.

`node.refreshBackend()` coalesces refreshes and returns success/failure. `node.probe()` observes backend health; `node.ping()` requires a transport. `NodeHealthMonitor`, `NodeSelector`, `NodeCircuitBreaker` and NodeFailover are available for advanced consumers. `drain(identifier)` stops new placement and attempts migration; `eject(identifier)` additionally removes the node according to its result. Failed/partial migrations and orphaned players must be handled explicitly.

Playback intent, player registration identity and node/session/transport ownership fence delayed recovery work. `VoiceRecovery` is internal and shared by worker failures and special voice close codes. It does not let a late `restart()` destroy a newer user intent, and it resets the reconnect budget only on acknowledged recovery. This client correctness does not certify audible continuity.

## Optional backend features

| Feature | Public entry points / constraints |
| --- | --- |
| NodeLink mixer | Player `addMix`, `getMixes`, `updateMixVolume`, `removeMix`; typed 0..1 mix volume, see [mixer](mixer.md) |
| Crossfade/fading | Player `setCrossfade`, `clearCrossfade`, `getCrossfade`, `setFading`, `clearFading`; acknowledgements do not prove audible overlap |
| Queue preload | Player `setNextTrack`, `clearNextTrack`, `getNextTrack`, `setQueuePreload`, `getQueuePreloadOptions`, `getQueuePreloadState`; respect queue/intent ownership |
| Source health | Node `getSourceHealth()` and source-health events; unknown data does not establish a healthy source |
| Lyrics/captions | Node `loadLyrics`, Player subscription APIs; provider/language availability is backend dependent |
| Chapters/meaning | Player `loadChapters`, `loadMeaning`; optional source/backend extensions |
| NodeLink groups/SponsorBlock | Low-level Rest group/state APIs; no local queue or audible synchronization guarantee |
| Stream formats/direct streams | Node stream APIs and typed formats; validate stream framing and consume/close the returned stream |
| Lavalink LavaLyrics | `node.getLavaLyrics(...)`; separate detected plugin and route |
| Lavalink SponsorBlock | Node category get/set/clear; separate contract from NodeLink SponsorBlock |
| VoiceReceiver | Optional NodeLink receiver; explicit application consent, lifecycle and privacy required |
| YouTubeLiveChat | `node.createYouTubeLiveChat(...)`; separate bounded optional connection lifecycle |

See [NodeLink](nodelink.md), [Lavalink plugins](lavalink.md), [compatibility evidence](backend-compatibility.md) and [real voice acceptance](live-voice-verification.md). No automatic Native Voice, FFmpeg, internal audio backend or client-side source extraction was added.

## Persistence and distributed applications

Memory and Local implement the storage boundary; RedisStorage accepts an injected Redis command client. Snapshots have validated schemas/revisions. The optional `IPlayerConfig.queuePreload` preference is retained as validated schema-1 metadata: `{ enabled: true, leadMs: 35000 }`. Both live export and stored export retain explicit enabled/disabled preferences. The synchronous setter schedules a storage write; inspect the stored export when confirmation matters. `getQueuePreloadOptions()` returns a detached configured preference, while `getQueuePreloadState()` reports local scheduler state. Snapshots also preserve optional `IPlayerConfig.crossfade`, `fading`, `loudnessNormalizer`, `ducking` and default `audioTrackId` intent. `getNativeAudioPreferences()` returns detached preferences, and `getNativeAudioApplicationStatus(feature)` reports current-session write acknowledgement of fading, crossfade, loudness normalization or ducking. The default audio track ID is distinct from the active track selection and does not prove availability of a provider language. Call `await player.inspectNativeAudioState()` for one bounded, read-only reconciliation against released NodeLink 3.10.0. It reports `match`, `mismatch`, `unknown`, `unconfigured`, `unsupported` or `unobservable` without returning raw player data. Lavalink and unverified versions do not receive this native read. This is distinct from the SDK's current-session PATCH acknowledgement and does not mutate preferences, apply changes or establish ownership of a remote preload. For a single read covering common playback fields, shared filter configuration and native observations, call `await player.inspectPlaybackState()` on released Lavalink 4.3.0 or NodeLink 3.10.0. Track comparison is opaque identity only; active position is not compared, and paused finite seekable tracks use a one-second tolerance. Filter statuses describe verified configuration values, not DSP equivalence. Unverified plugins/native filters and transition markers remain unknown. A NodeLink scalar filter-volume readback is not verified; player volume is compared separately. Restoring metadata itself never issues native writes or starts playback. A subsequent normal play/restart or explicit `setCrossfade()` can acknowledge crossfade on the compatible backend; use `getCrossfadeApplicationStatus()` to distinguish this session's acknowledgement from remembered intent. Adopted NodeLink sessions additionally require a confirmed `clearNextTrack()` (or another acknowledged explicit next-track clear) before automatic queue preparation can resume, because the released player read does not expose next-track state. Clearing may discard an existing manual server reservation. Redis leases add CAS/fencing and per-guild ownership only when explicitly configured. RedisGuildIpcRouter uses `nyxlink/guild-voice/2`, monotonic sequences and deduplication; authenticated IPC and gateway delivery belong to the host application. Do not share one guild's active voice session between unfenced owners. See [Redis storage and IPC](redis-storage.md).

## Logging, telemetry and extensions

AuroraEvents, native Pino serialization, the optional Aurora pipeline, Inspector and TerminalDashboard provide the single canonical logging architecture. The dashboard sends aggregate observations through the existing Manager route; typed snapshots remain explicit local reads. Migration stages expose actual acknowledgements and partial cleanup/rollback results. REST observations omit raw request/response secrets. See [logging guide](logging-guide.md), [private metrics](private-metrics.md) and [extension lifecycle](extensions.md). The SDK does not start a Redis or OpenTelemetry service. Extensions are trusted application code, not an untrusted-code sandbox.

## Error handling

Catch rejected async commands and inspect typed `code`/status where present. FeatureUnavailableError, ProtocolResponseError, NoEligibleNodeError, CircuitOpenError, HttpError, HttpPolicyError, TrackResolutionError, snapshot validation/conflict, PlayerOperationCancelledError and ExtensionLifecycleError distinguish different boundaries. A missing session/player is different from an unsupported route. An invalid response must not be treated as a capability success. Avoid retrying a non-idempotent mutation merely because its response was lost.

`diagnoseError` produces redacted advice from known errors; it does not automatically retry or fix backend behavior. Application event observers should also catch their own failures. The optional ExtensionContext observer wrapper provides isolation for hooks registered through it.

## Versions

See the [changelog](../CHANGELOG.md) and [GitHub releases](https://github.com/SebasLoadJs/NyxLink/releases). The development branch may contain changes not yet published to npm. Backend protocol acknowledgement does not certify audible Discord playback.

### NodeLink filter animation

```ts
player.filters.setTimescale({ speed: 1.15 });
await player.filters.apply({ transitions: { timescale: { durationMs: 500, curve: 'sinusoidal' } } });
```

Native transitions accept `linear`, `exponential` and `sinusoidal` curves and nonnegative integer milliseconds (zero requests an instant change). Only already configured filters can be targeted. An explicit transition requires NodeLink and is rejected on unsupported nodes. NyxLink does not store the transition instruction in its recovery settings; server-side defaults and retained settings may still control later transitions. Audible animation is backend-dependent.

### Explicit playback settings repair

`await player.repairPlaybackState({ volume: true, paused: true, filters: true, loudnessNormalizer: true })` opts into repairing selected, observed differences against the current local intent. No fields default to enabled. The pinned released contracts are Lavalink 4.3.0 and NodeLink 3.10.0. A single serialized operation performs at most GET → PATCH → GET, each with a two-second transport budget. The PATCH is restricted to common player volume and pause, fully verified shared filters on Lavalink, and observable NodeLink loudness normalization. Unknown, unsupported, suspended or unsafe fields are not written. NodeLink filter replacement is deliberately excluded because patch/transition semantics do not prove a complete safe replacement. A mismatched track or known mismatched voice channel blocks writes; pause repair requires an active or paused local track. No seek, track replacement, voice change, preload modification, automatic correction, 404 recovery or retry is performed. A potentially dispatched write without verified readback is indeterminate. The report contains sanitized statuses, not credentials or raw state. Local command/ownership/session fences do not provide an atomic compare-and-swap against external server writers, and confirmed readback is not proof of audible DSP equivalence.

NodeLink 3.10.0 additionally accepts `fading: true` in the repair selection. Its [released setter](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L3439-L3447) replaces the verified fading configuration without changing next-track state. The [crossfade setter](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L5423-L5438), by contrast, can clear or reschedule an existing reservation, so crossfade is deliberately not a repair option. Use the existing explicit crossfade API for that behavior. Top-level ducking and nextTrack are not observable in the released readback. Fading includes the nested ducking preference when configured, not the independent toggle. Current-session fading acknowledgement is invalidated on dispatch and re-established only after a confirmed readback.

### Decoded stream metadata (NodeLink 3.10.0)

```ts
const info = await node.rest.getNodeLinkDecodedStreamInfo(track.encoded, {
    format: 'wav', range: 'bytes=0-43', timeoutMs: 5000
});
```

The explicit HEAD request returns the format, status (200/206), range support, optional length and validated content range without opening a client audio stream. It does not verify playable source access, actual decoder length or audible seek. This supports raw/PCM and WAV only on the pinned released NodeLink contract; passthrough may contact a provider and is excluded. The encoded track must be placed in the URL query by the native API: only use trusted nodes and redact query strings in server/proxy logging. The request is bounded, cancellable and does not redirect or retry.

### Existing-session HLS HEAD metadata

NodeLink 3.10.0's [native HLS handler](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/hls.ts#L42-L205) supports HEAD for playlist, init and media resources. The SDK exposes `getHlsResourceInfo(sessionId, {kind:'playlist'})`, `{kind:'init'}`, or `{kind:'segment', index:0, allowPreparation:true}`. Each sends exactly one bounded HEAD for an existing session ID, no encoded track or automatic session creation, redirect or retry. Length and expected MIME are validated, no raw response headers or body are returned, and stale node/socket/session responses are rejected. The separate `hls:head` observation does not certify the GET feature, fMP4 body, or playback. HEAD error responses carry no JSON body, so 400/404 do not establish endpoint absence. The released [session implementation](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/hls/HLSServer.ts) refreshes access time even for playlist/init queries. Segment HEAD is not a cache-only read: it updates segment demand and may generate/fetch/cache source audio; explicitly acknowledging preparation is required even if a segment is believed cached. Cancelling the client request does not prove cancellation of server processing. The official generated-fixture test compares HEAD lengths against the existing playlist/init/last cached fragment; CI evidence remains required.

### Native control and lifecycle observations (NodeLink 3.10.0)

```ts
manager.on('nodeLinkControlEvent', (player, observation) => {
    if (observation.kind === 'seek') {
        // deltaMs is signed: a backward seek has a negative displacement.
        console.log(observation.positionMs, observation.deltaMs);
    }
});
```

The detached released-contract observation covers volume, seek, pause, player creation, destruction and voice reconnect/connected notification. It never includes the raw native voice object or credentials. It is emitted before the legacy state mutation; synchronous changes of current node/session/intent cancel stale processing. Existing raw and legacy handlers remain available (they may expose sensitive native payloads). This is a server event observation, not proof of remote playback intent or audible voice state.

Typed lyrics and stream observations are also fenced against synchronous raw/legacy listener changes of player ownership, current track and playback intent. Because native lyrics messages do not identify the playback attempt, this does not correlate late server messages with an exact track or guarantee lyric timing after a seek.

### Lavalink Prometheus scraping

Use `node.rest.getLavalinkMetrics(['jvm_memory_bytes_used'], { endpoint: '/internal/metrics', timeoutMs: 2000 })` when the operator has enabled Prometheus and set that literal endpoint in Lavalink. Omit the options to use `/metrics`. The path must be absolute on the configured node, with safe literal segments; URL origins, traversal, encoded segments, query, fragments and wildcard mappings are rejected. This is distinct from NodeLink metrics and does not change node playback health.

### Explicit NodeLink HLS HEAD creation

`node.rest.createHlsSessionResourceInfo(encodedTrack, { kind: 'playlist' }, { allowSessionCreation: true, segmentDuration: 1 })` creates a fresh native HLS session using HEAD on NodeLink 3.10.0 and returns the new session ID and metadata without downloading the manifest. The resource can also be `{ kind: 'init' }` or `{ kind: 'segment', index: 0, allowPreparation: true }`. Creation and segment generation are server-side work: do not issue automatically or retry after a timeout; a timed-out creation may remain until server expiry. Continue with the returned ID via the existing playlist/init/segment or HEAD read methods.

### NodeLink source HEAD metadata

`node.rest.getNodeLinkSourceStreamInfo(encodedTrack, { format: 'passthrough', allowSourceResolution: true, range: 'bytes=0-43' })` asks the pinned NodeLink server for selected original-source representation metadata without downloading audio. For `format: 'formats'`, HEAD reports the JSON representation length; the actual list requires `getStreamFormats`. Source resolution is explicit (server-side provider or HTTP-origin work can occur). A 200 response may ignore a range; use `rangeApplied` and do not infer audible seek success. No raw provider URL or response headers are returned.

### Bounded NodeLink profiler SSE

Call `node.rest.collectNodeLinkProfilerSnapshots({ code, scope: 'master', allowStreaming: true, sampleCount: 3, intervalMs: 2000 })` for an explicitly requested, bounded collection of native status events. Authentication stays in headers; TLS is required outside explicitly permitted numeric loopback HTTP. Returns typed snapshots and warning codes only, not allocation callsites, raw error messages or inspector URLs. The SDK closes the client stream at the sample/time/byte limit, does not reconnect automatically, and does not certify server-side cleanup after an early disconnect. Use `getNodeLinkProfilerStatus` for one snapshot.

### Explicit native profiler sequences

`runNodeLinkProfilerSequence({ code, scope: 'master', action: 'allocTop', confirm: true, allowResourceImpact: true, allowExistingSamplingStop: true, durationMs: 1000 })` invokes the official allocation sampling sequence with explicit permission to potentially stop a pre-existing sampler. The `all` action captures status, forces GC, captures status again and requests a heap snapshot; it requires explicit resource-impact consent. Both can affect playback latency and write server-side files. Use only on an operator-authorized node when diagnostic work is appropriate. The SDK preserves per-step success/failure but omits raw paths and callsites; timeout/abort does not prove cancellation or rollback. No automatic retry, worker-selector fallback or remote inspector opening/closing is exposed.

### HTTP stream lifetime

Stream opening timeouts include connection establishment, time waiting for an HTTP agent socket, response headers and bounded non-success response bodies. The opening deadline is cleared when successful headers arrive; ongoing audio is governed by socket inactivity and caller cancellation, not by total playback duration. `ETIMEDOUT` and network error codes are retained. A zero timeout retains the legacy disabled-deadline behavior. Streaming is not automatically retried.

### Shared search cancellation

Opt-in search deduplication retains one backend completion handler per shared operation. A cancelled subscriber is removed synchronously, with its caller abort listener, without cancelling other subscribers. When the last subscriber cancels, the key is released immediately and the backend receives an abort signal; a later response cannot overwrite a replacement operation. Closing the manager rejects remaining shared subscribers even if a backend ignores cancellation. The existing coalescing limit of 128 distinct pending keys and unshared overflow behavior are unchanged; this is not a global request concurrency limit.

### Optional backend search admission

Configure `options.search: { backendConcurrency: 8, backendQueueLimit: 100, deduplicate: true }` to cap concurrent backend `loadTracks` dispatches from a manager. Concurrency accepts 1–100, queue capacity 0–10,000 (default 100 when enabled); both are captured on manager creation. Without `backendConcurrency` the existing unlimited dispatch behavior remains. A full queue rejects with code `SEARCH_QUEUE_FULL` rather than fabricating an empty result or falling back. Caller timeouts include queue waiting; cancelling a queued caller removes its slot immediately. Shared requests join before admission; cache hits bypass admission. Each fallback dispatch is separately admitted and verifies the same node/session/socket before sending. An active transport retains its slot until settlement, even if a caller aborts and the transport ignores cancellation. This limit does not govern native providers, custom resolvers, direct REST calls, player commands or other managers; it is not a global HTTP connection limit.

Read `manager.getBackendSearchStats()` for a detached, manager-local admission snapshot. Disabled admission returns `{ enabled: false }`; enabled admission reports current/peak active and queued slots, limits, closed state, admitted and settled totals (including rejected admitted operations), queue-full rejections and queued cancellations (including shutdown). These are slot observations, not successful tracks or network request counts. A caller aborting an active non-cooperative transport does not count as settlement until the operation settles. No query strings or identifiers are collected. The optional authenticated `/search` route and fixed Prometheus metrics expose the same admission aggregates.

### Bounded search cache bytes

Opt-in `options.search.cache: { ttlMs: 60000, maxEntries: 100, maxBytes: 16777216 }` now bounds retained serialized UTF-8 keys and values as well as entry count. `maxBytes` accepts 1–134,217,728 bytes (default 16 MiB). Oversized results bypass caching without displacing smaller entries; the result still reaches the caller. Cached wire results are parsed independently per caller, requester metadata is removed, and non-JSON metadata bypasses the cache. Expired entries and reduced limits are pruned on lookup/insertion, with no background timer. Selecting a new session/backend/socket for an existing node removes the prior owner's entries. Replaced node instances use independent keys; inaccessible old entries remain bounded and expire or are evicted normally. The budget is serialized bytes, not an exact process RSS/heap bound, and transient serialization and request/result processing are outside it.


## Adaptive acoustic autoplay

When autoplay is enabled, the adaptive ranker is the default. It starts with supported provider recommendations and the existing synchronous metadata preference callback, then attempts acoustic ranking on a NodeLink-capable node only when there are at least two metadata-preferred candidates. Autoplay itself remains disabled by default unless enabled by the application. Use `options.acousticRecommendations: false` for metadata-only traditional autoplay. It never adds candidates or overrides explicit user preference scores, a manual queue entry, stop or player destruction.

```ts
const manager = new Manager({
  nodes,
  send,
  options: {
    acousticRecommendations: {
      source: 'nodelink', // default
      fallback: 'traditional', // default; 'none' ends autoplay if acoustic ranking is unavailable
      sampleMs: 6000,
      maxCandidates: 3,
      timeoutMs: 7500,
      cacheEntries: 128,
      cacheTtlMs: 300000
    }
  }
});
```

The default opens bounded independent raw PCM reads on a capable NodeLink node only while autoplay is choosing a track. Use trusted nodes and authorized sources; set `acousticRecommendations: false` to prohibit these extra reads. No streams are opened on Lavalink in native mode. To use Lavalink or an application-controlled local/authorized audio source, choose `source: 'custom'` and supply `loadPcm(track, { guildId, nodeId, signal, maxDurationMs })`. The callback receives a frozen track identity view, must return a Node.js Readable of 48 kHz stereo S16LE PCM (or undefined), and should cooperate with the abort signal. The SDK consumes and closes each returned stream. No URLs or provider credentials are invented by NyxLink. Livestream tracks and disabled sources are skipped.

The CPU-only analyzer uses a bounded prefix, stereo RMS/peak, fraction of quiet sample frames, FFT band powers (50–250, 250–1000, 1000–3000, 3000–6000 Hz), normalized spectral centroid, approximate pitch-class chroma and an optional envelope-periodicity BPM estimate. Chroma is not a musical-key estimate; the short-window tempo can be octave-ambiguous or unknown. The box-filter downsampling and simple signal descriptors are heuristics, not a certified LUFS, mood, genre, vocal, fingerprint or full-song analysis. `analyzePcm(buffer)` and `compareAcousticProfiles(a,b)` can also be used independently on authorized, decoded samples. The SDK retains no PCM after analysis.

`maxCandidates` is 2–6 (default 3); `sampleMs` is 1000–12000 (6000 default), so a collector allocates at most 2,304,000 bytes per active sample. At most two acoustic ranking operations run concurrently per Manager; each samples the seed and candidates sequentially. A single 100–15000 ms deadline (7500 ms default) covers the ranking. There is no waiting queue when the ranking budget is exhausted. Cancellation returns promptly even for an uncooperative async custom callback; its slot stays occupied until it settles, and any late stream is closed. A synchronous blocking callback is application code and cannot be interrupted. NodeLink may download more data internally than the client sample limit; the SDK does not promise an end-to-end bandwidth limit.

Only successful immutable profiles are cached, scoped by manager, guild, node identifier and encoded track hash. The in-memory LRU is capped at 256 entries (128 default), with configurable TTL (5 minutes default); zero entries disables caching. No per-listener learning, persisted listening history, raw samples or external recommendation service are added. At least two scored candidates are needed to change the original selection. With `fallback: 'traditional'` (default), the original metadata-only candidates remain eligible on insufficient samples, lack of PCM, timeout, overload or unsupported backends. With `fallback: 'none'`, no automatic track is selected in those cases, so the existing queue-end/auto-leave handling applies; manual playback and cancellation behavior are unchanged. Existing metadata preferences still constrain the candidate set. If they narrow it to a single candidate, traditional fallback can select it; strict fallback ends the queue. Scores within 0.015 remain tied. Playback uses the existing acknowledgement-based guard. This is an adaptive recommendation ranker, not beat-matched AutoMix/Crossfade scheduling. Native analysis telemetry, harmonic transition tuning, whole-song accuracy and real playback acceptance remain independent.
