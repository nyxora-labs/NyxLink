# Node selection and caller-scoped hysteresis

Existing strategies and defaults remain available. System-load scoring uses backend-aware pressure. Weighted selection is opt-in per `findNode`/`NodeSelector.select` call:

```ts
const destination = manager.nodes.findNode({
  backend: 'nodelink',
  requiredCapabilities: ['nextTrack'],
  region: 'us',
  preferSource: 'youtube',
  scoreWeights: { players: 1, cpu: 100, memory: 20, latency: 0.1, priority: 1 },
  preferredNode: currentNode.identifier,
  minimumScoreImprovement: 2,
});
```

Cost is the sum of selected metric × weight: player count plus local recovery pressure, backend-aware system load pressure, used/allocated memory ratio, measured WebSocket latency in milliseconds, and configured priority (lower wins; default zero). Weights must be finite nonnegative numbers up to 1,000,000 with at least one positive weight. Zero disables a metric. Invalid options fail before selection.

CPU/memory/player statistics require a known local `statsReceivedAt` no older than `manager.options.node.maxStatsAgeMs` (default 120,000 ms), and not in the future. Missing, stale, negative or nonfinite telemetry costs Infinity; missing WebSocket latency is not fabricated as zero. Priority may be negative. A finite score beats unknown scores. If every candidate has unknown selected metrics, player-count strategies first prefer lower recovery pressure and otherwise preserve insertion order; use health/availability requirements to control admission separately.

Eligibility, exclusion, circuit/draining checks, health filtering, readiness, region and source-health preference run before scoring. Hysteresis cannot restore a node removed by those rules. An eligible `preferredNode` with a finite score is retained until the best candidate improves its cost by **more than** `minimumScoreImprovement` (absolute cost units, default zero). The same margin works with existing numerical strategies; random selection ignores the margin unless weighted scoring is requested.

The caller supplies the preference on each call. There is no global sticky node, retained player reference, polling timer or automatic migration. A disconnected node never survives because of hysteresis. Source-health ranking already incorporates observed provider status/circuit state; node circuit breakers remain hard eligibility gates. This API does not invent server worker statistics or promise regional latency from configured region names.

See [pending acceptance](pending-real-world-acceptance.md) for load/region and audible migration exercises.


### Native audio recovery

On migration, the shared playback state is restored independently of NodeLink-only controls. Native fading, crossfade, loudness normalization, audio track selection and extended filters are projected against the destination. Unsupported settings are retained in the live player and omitted from recovery requests; compatible destinations can receive them again. The recovered `playerNodeFailover` report optionally includes `suspendedFeatures` and `manualPreloadDiscarded`. Queue-backed preloads are rebuilt rather than reusing stale source-node encodings. Use `player.getQueuePreloadState()` to inspect a detached preference (`enabled`, `leadMs`) and local status (`disabled`, `suspended`, `unknown`, `waiting`, `pending`, `reserved`). A known unsupported destination suspends the live preference and reports `queuePreload` in `suspendedFeatures`; it does not continually enqueue preparation. A committed migration resets source retry backoff and reconciles eligible queue entries against the new session. A reserved status describes a locally acknowledged reservation, not proof of remote buffer health or gapless audio. Enabling the preference still requires NodeLink support, and this preference is not persisted across process restart. Automatic maintenance admission remains unchanged.

Explicit native controls remain capability-gated. Applications can use `filters.apply({ compatibleOnly: true })` to apply the compatible subset while preserving the original filter preferences. This is not a guarantee of audible continuity. LavaDSPX compatibility is projected separately; arbitrary plugin filters are not guaranteed portable. See [optional mixer reconstruction](mixer.md#optional-mixer-reconstruction). Real backend/voice acceptance remains required.

### System load across backends

Lavalink provides measured utilization (0–1). NodeLink reports one-minute OS load average; NyxLink divides that average by the logical core count for `cpuSystem`, `leastLoad`, weighted CPU cost, penalties and health thresholds. This estimates pressure per core, not actual CPU utilization, and can exceed 100%. The native `node.stats.cpu.systemLoad` and application load fields are preserved. `node.health.cpuMetric` identifies the metric underlying `cpuPercent`. A NodeLink snapshot without a valid core count has unknown pressure; its cost is Infinity rather than zero. No added polling or automatic migration.


### Recovery admission and destination pressure

NyxLink now reserves a local destination slot synchronously before each bounded failover transfer and releases it exactly once on success, failure or cancellation. Player-count based selection adds the local pending and recently acknowledged arrivals to the reported player count as a conservative scheduling hint, never modifying native stats or claiming the estimate is a measured count. Successful arrivals remain until a new stats sample, connection identity change or two minutes after the latest arrival; pending reservations survive new samples but not a replaced connection. Unknown/equal player costs use fewer reservations as a tie-break. Explicit priority, random and non-player strategies retain their ranking; playingPlayers uses the reservation hint only for equal costs. Hard backend, feature, region and circuit constraints and the existing per-manager concurrency/queue budget remain in force. Known stale/future stats no longer win legacy measured strategies; untimestamped caller-provided stats retain compatibility. This is local to one SDK process and cannot see other clients or guarantee target capacity. No extra polling, retained player references, timers or automatic migrations were added.

Compatibility: the original one-argument circuit run declaration is retained as an overload; LavaSearch keeps its session-change diagnostic. Detached SponsorBlock responses explicitly reject NODE_REQUEST_CANCELLED rather than returning a stale read; inventory is still untouched.


### Optional destination recovery admission

`options.node.recoveryConcurrencyPerNode` accepts an integer 1–100, captured alongside the manager's existing recovery queue/concurrency limits on first failover. It is opt-in (undefined means no additional cap). The reservation limits concurrent automatic inbound transfers per node object and remains held until that transfer settles, even if its session changes; it is not a limit on total server players or measured backend capacity. Saturated nodes are temporarily excluded from selection. If another eligible destination exists, normal requirements and recovery ranking apply; if only saturated eligible destinations exist, the operation waits for a release without consuming an attempt. A new user intent aborts admission waiting. Failures and cancellation release the reservation, and hard requirements are rechecked before a subsequent transfer. Waiting uses bounded manager recovery slots and event-driven notification, with no polling or extra network traffic. It does not coordinate multiple SDK processes, constrain direct user transfers, or guarantee throughput; waiting within an active recovery slot can delay later queued work. The default retains the previous behavior. No new real-world capacity claim.

Example configuration (illustrative, tune to observed deployment capacity):

```ts
const nodeOptions = { recoveryConcurrency: 8, recoveryConcurrencyPerNode: 2, recoveryQueueLimit: 100 };
```


### Sustained-load indicators (advisory)

NyxLink now observes accepted, fresh WebSocket statistics and installed REST probe snapshots without adding timers, polling or audio traffic. `node.loadTrend` and `manager.nodes.getLoadTrends()` expose detached, credential-free evidence: observing, healthy, elevated, degraded, recovering or unknown. The policy samples at least 30 seconds apart, uses the configured CPU/memory overload thresholds (early warning at 85% of either threshold), and requires three separated elevated/overloaded observations to confirm a warning/overload, plus two below-warning observations to clear a latched degradation. Stale data, changed thresholds, unknown backend identities and replaced sessions reset the evidence. Rapid repeated probes cannot satisfy confirmation; newer below-threshold metrics immediately suppress the advisory rebalanceCandidate flag even before hysteresis clears. NodeLink uses load-average pressure per core rather than CPU utilization. These are deterministic observations, not a statistical prediction or an autonomous migration; no player is moved by reading or recording a trend. The evidence alone does not cause a migration; optional automatic maintenance uses the separate policy below.


### Opt-in discretionary rebalancing

Set `options.node.autoRebalance: true` to permit a single opportunistic migration per manager at a time, triggered by accepted stats from a confirmed overloaded source. The default remains disabled. By default only idle or paused, registered players without pending commands or recovery are eligible. The additional active-playback policy below is independently opt-in. Destinations must be ready, of the same confirmed backend kind, satisfy the player's hard requirements, have confirmed healthy trends and current CPU/memory below early-warning levels, and have no unacknowledged local arrival pressure. The routine uses the existing recovery concurrency and per-destination admission limits; it skips a busy recovery queue, never adds to its backlog, and rechecks eligibility and playback intent immediately before transfer. Each attempt imposes two minutes of source cooldown and five minutes of player cooldown, including failure. Failed attempts do not initiate destructive fallback or evict the source. Normal failure recovery remains independent. The default policy does not move actively playing guilds or guarantee gapless transfer; neither policy coordinates other SDK processes or promises remote capacity. It adds no timers or polling.


### Rebalance outcome telemetry

Subscribe to `manager.on('playerNodeRebalance', (player, report) => ...)` for exactly one terminal report per admitted automatic attempt. The local report includes source/target identifiers, backend family, fixed status/reason codes and monotonic duration in milliseconds; it contains no raw errors or provider payloads. A rejected transfer without superseding intent is a failure, not a cancellation. A newer command, replaced guild or aborted ownership is reported as cancelled. Skipped eligibility evaluations and a busy recovery queue are not attempts. A confirmed live committed destination is recovered even if a later user command follows the commit. This is an SDK-level acknowledgement, not an audio continuity or source-cleanup guarantee; inspect existing migration reports separately for cleanup warnings.

`manager.nodes.getRebalanceStats()` exposes detached manager-local totals (attempts, inFlight, recovered, failed, cancelled and lastDurationMs when available). Counters are independent of listener exceptions and reset on a new Manager. Optional OpenTelemetry uses `nyxlink.rebalance` operation spans, duration histogram and fixed operation outcome counters; no node/guild IDs or error messages become metric attributes. The private metrics server also exposes aggregate /rebalance and Prometheus counters. No polling or additional audio requests.


### Guarded active-playback rebalancing (additional opt-in)

`options.node.autoRebalancePlaying: true` requires `autoRebalance: true` as well; neither is enabled by default. The default active policy supports **Lavalink-to-Lavalink only**; the separately gated NodeLink policy is below. It prefers all eligible idle/paused guilds first. An actively playing candidate must have an exact registered source, connected voice session, no pending commands/recovery, no recent voice move or known stuck/silent detection, a finite seekable non-stream track at least five seconds in, at least thirty seconds remaining plus local sample age, and no configured crossfade, manual next track, plugin filters, deferred provider stream resolution or non-unit speed/rate. Two locally received, advancing gateway position observations at least one second apart and no more than fifteen seconds apart are required. The last observation must still be fresh and match the current track, local playback intent, node session, socket, backend and position. Duplicate/stale/out-of-order samples do not establish progress; seeks, pauses and resumes clear progress. There is no extrapolation of remote clock or synthetic position estimate. Eligibility is rechecked at admission and immediately before transfer; existing migration/rollback, cooldown and emergency recovery limits remain in place.

This is deliberately not a gapless or interruption-free handoff; the existing migration restores the acknowledged track position but backend/voice operations may cause a gap or replay. Complex NodeLink active playback remains excluded; the simple-playback opt-in below checks native state. Idle/paused same-backend NodeLink rebalancing still works as before. No new timers, REST polling or audio requests are introduced by the eligibility monitor.


### Simple active NodeLink rebalancing (third opt-in)

`autoRebalancePlayingNodeLink: true` additionally requires both existing rebalance flags. Only same-version **released NodeLink 3.10.0 → 3.10.0** with simple finite playback is eligible. This contract is based on the released [player serialization](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/player.ts) and [mix list route](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/api/sessions.id.players.id.mix.ts), not a proposal or a development build.

Operators must use exclusively controlled players, with no out-of-band REST writers, and compatible source/target configuration with native fading, crossfade, ducking, normalization and automatic preloads disabled by default. The released player GET does not expose the entire ducking, preload or transition runtime state. The explicit third opt-in accepts this operational limitation; no gapless guarantee. Before active admission, the player must have acknowledged `clearFading()`, `clearCrossfade()`, `setLoudnessNormalizer(false)`, `updatePlayer({ ducking: false })` and `clearNextTrack()`; ducking and preload clear evidence is fenced to the current node session. Do not perform those resets just to force migration on a guild that intentionally uses native audio. The policy excludes pending/prepared preloads, selected alternate audio, any filter settings, native fading, live streams and shortened end times. Existing active eligibility and idle-first preference remain in force.

After recovery admission the SDK makes at most one player GET and one mix-list GET, with a shared two-second deadline and playback cancellation signal. It checks reported track, connected position/volume, explicit disabled fading/crossfade/normalization, empty filters and no mix layers. A missing, invalid, delayed or unsafe response fails closed (no transfer); command revision, node and player identities, headroom and progress are checked again immediately before transfer. Fixed terminal reasons are `native-state-unsafe` and `native-state-unavailable`; changed intent is cancelled separately. No periodic remote preflight polling is added, and existing cooldown applies to attempted reads. Acknowledged explicit ducking is remembered and restored through the normal advanced-audio projection. This does not prove absence of unobservable external mutations or guarantee continuity of a remote stream.

### Exact cross-backend track resolution (manual opt-in)

`await player.transferNode(destination, true)` uses strict track resolution instead of metadata fallback. For a different confirmed backend, the destination must load the original HTTP(S) URI and return the same source name and nonempty provider identifier, finite seekable non-stream metadata, duration within 1,000 ms of the original and a valid resume position. Internal stream placeholders and ambiguous backend provenance are rejected. No alternate search is attempted; ordinary transfers and emergency failover retain their existing behavior. If lookup fails or the source identity changes before the handoff, ownership stays unchanged. Same-backend transfers retain their opaque encoding path when provenance is confirmed. This is a recording-identity check for the current track, not a guarantee of matching audio bytes, compatible native effects, queue entries, gapless playback or backend availability. Automatic cross-backend rebalancing is not enabled by this option.

### Discretionary cross-backend maintenance (separate opt-in)

`autoRebalanceCrossBackend: true` additionally requires `autoRebalance: true`. Same-backend healthy destinations are always preferred for a given eligible player. The first policy supports only **released Lavalink 4.3.0 ↔ NodeLink 3.10.0** with idle (no current track) or paused players, empty queue and history (unless the bounded queue opt-in below is enabled), confirmed voice credentials, and no local filters (unless the static-filter opt-in below is enabled), alternate audio, end-time limit, enabled native effects or pending preload. A paused track must be finite, seekable, have an HTTP(S) URI and provider identity, and both nodes must advertise that source. Active playback across backends remains excluded even with the other active flags. Existing hard node requirements, recovery slots, headroom and cooldown still apply.

The source player must be remotely connected, have the same paused state, volume, track and near-identical position (within one second). An idle source must explicitly report a null track. Lavalink must report the expected filter state (empty by default); NodeLink additionally requires the previously documented explicit disabled native acknowledgements, empty mix layers, no active fading/crossfade/normalization/preload and no filters beyond the optional static subset. At most one player read and, for NodeLink, one mix read share the two-second deadline. Unavailable/unsafe state fails closed. The automatic transaction uses exact track resolution and rechecks its single-use admission, source and target sessions, local commands, queue/history and voice state before changing ownership. No new polling or active cross-backend migration is introduced.

Operators must exclusively control these players, use compatible source/target configuration (including disabled NodeLink native defaults) and avoid out-of-band plugin mutations or audio features not represented in the released API. This intentionally rejects many otherwise valid players; it does not guarantee byte-identical recordings, seamless voice handoff, or preservation of unreported plugin state. Manual transfer and emergency failover retain their previous defaults.

### Bounded queue and history portability

`autoRebalanceCrossBackendQueue: true` requires both existing cross-backend and general rebalance flags. At most eight combined pending/history entries are admitted, independently of the application's configured queue size. Every entry must satisfy the advertised-provider, original URI, known/inferred source-backend provenance, finite seekable recording and disabled-source checks. Entries whose encoding provenance belongs to a different backend, internal streams, live tracks or oversized lists are excluded. No change to manual transfers or emergency failover.

The automatic transfer resolves the current and every queued/historical recording against the target with a shared eight-second cancellation deadline, sequentially (at most nine URI lookups, no metadata fallback). Repeated references to the same track object are resolved once within the lists; distinct entries are retained. A historical completed track is resolved using a zero-position detached copy; its prior position is retained up to the destination duration. The resolver preserves requester, user data, origin and retry count; the returned plugin metadata and encoding belong to the destination. The actual source entries are not mutated while resolving. Changes to list order, membership or serialized track metadata invalidate the pre-handoff decision. The replacement lists are installed only after destination restoration, and persisted with the normal owner transaction. A failed restoration never installs them; a persistence failure rolls back the installed references without resurrecting removed entries or dropping new/reordered entries. This is bounded local SDK evidence, not a guarantee of continued provider availability, remote plugin state or gapless audio; active cross-backend playback remains excluded.

### Static filter portability (separate opt-in)

`autoRebalanceCrossBackendFilters: true` requires the general and cross-backend rebalance flags. It expands paused/idle admission to the following configuration subset only (the modulation rows additionally require their own opt-in), when both released nodes advertise the individual filter:

| Filter | Cross-backend automatic policy |
| --- | --- |
| Equalizer | Allowed: unique bands 0–14, gains -0.25 to 1; compare sorted bands |
| Channel mix | Allowed: four weights in 0–1, expand omitted weights to shared defaults |
| Independent filter volume | Blocked: not a registered NodeLink 3.10.0 processing filter; player volume is a separate control |
| Karaoke | Allowed: level/monoLevel 0–1, band 20–20,000 Hz, width 1–10,000; shared defaults |
| Distortion | Allowed: eight coefficients in -4–4; shared defaults |
| Timescale | Deferred: playback rate and position semantics |
| Tremolo, vibrato | Separate modulation opt-in: both frequency (0.01–14 Hz) and depth (0.01–1) must be explicit |
| Rotation | Separate modulation opt-in: zero or 0.01–10 Hz; negative and near-zero ambiguous values blocked |
| Low pass | Deferred: different implementation and default smoothing |
| NodeLink echo, chorus, compressor, highpass, phaser, spatial, reverb, flanger, phonograph, tesseract | Blocked: backend-specific effects |
| Plugin filters, including LavaDSPX | Blocked: no generic equivalent or safe parameter translation |

Evidence: [Lavalink 4.3.0 filter protocol](https://github.com/lavalink-devs/Lavalink/blob/4.3.0/protocol/src/commonMain/kotlin/dev/arbjerg/lavalink/protocol/v4/filters.kt), [Lavalink filter chain](https://github.com/lavalink-devs/Lavalink/blob/4.3.0/LavalinkServer/src/main/java/lavalink/server/player/filters/FilterChain.kt), [NodeLink 3.10.0 filter registry](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/processing/filtersManager.ts), [NodeLink player state](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/player.ts), [equalizer](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/equalizer.ts), [channel mix](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/channelMix.ts), and [low pass](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/lowpass.ts).

`player.filters.getCrossBackendPortability(destination)` returns a detached advisory report with portable, transferable and blocked keys. It does not confirm remote state, configuration flags, source/target health or signal equivalence. Source preflight compares the complete accepted static filter configuration against the local intent, normalizing Lavalink's direct list and NodeLink's wrapped equalizer bands, shared defaults and equivalent Float32 representations. Unknown keys, transitions, disabled markers, unsupported capabilities, and mismatched remote state fail closed. The local settings are fenced through the lookup and transaction. For a nonempty accepted configuration the restored destination must confirm the same settings via one additional bounded two-second GET before source cleanup. Missing or mismatched confirmation rolls back ownership. Default filter-free migration adds no new destination read.

Both servers may implement different DSP algorithms even for the same settings; this is **configuration portability**, not identical audio output or preservation of filter runtime buffers. NodeLink automatic filter transitions must be disabled for these players. The previous same-backend active policy and manual/emergency transfers remain unchanged.

#### Expanded shared settings and modulation

The static filter option also admits bounded karaoke and distortion **configuration**, using their identical released default values; it does not attest to equivalent DSP algorithms or filter memory. `autoRebalanceCrossBackendModulation: true` additionally requires the filter, cross-backend and general rebalance flags. It admits explicit bounded tremolo/vibrato and nonnegative rotation **only for idle/paused maintenance**. In the released implementations Lavalink defaults tremolo/vibrato to 2 Hz and 0.5 depth while NodeLink defaults omitted values to zero; there is no shared default, so partial configurations are rejected. Modulation phase, delay buffers and fade state are not transported; the target initializes its own DSP state. Both nodes must advertise every requested filter and the original/target reads must confirm every parameter. Unknown fields, transitions, missing modulation settings, and out-of-range values fail closed. Bounds are conservative SDK admission limits, not upstream API maxima or acoustic guarantees. Timescale and low-pass remain excluded from automatic cross-backend migration.

Additional source evidence: [NodeLink karaoke](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/karaoke.ts), [distortion](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/distortion.ts), [tremolo](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/tremolo.ts), [vibrato](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/vibrato.ts), and [rotation](https://github.com/PerformanC/NodeLink/blob/v3.10.0/src/playback/filters/rotation.ts).
