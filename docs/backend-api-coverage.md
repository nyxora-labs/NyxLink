# API coverage inventory — 2026-11-26

Audit inputs: [NodeLink source 86c6a00](https://github.com/PerformanC/NodeLink/tree/86c6a00d022cbf1cafdbc5eea39a2b7033637485/src/api), [Lavalink v4 REST](https://lavalink.dev/api/rest), [official plugin catalog](https://lavalink.dev/plugins), [NodeLink REST](https://nodelink.js.org/docs/api/rest), [NodeLink community plugins](https://nodelink.js.org/docs/plugins). Source inventory is not evidence of real provider or audio availability.

## REST and WebSocket coverage

| Route family | NyxLink entry | Status |
| --- | --- | --- |
| version, info, stats | Rest.getVersion/getInfo/getStats | Existing |
| loadtracks, decodetrack, decodetracks | Rest.loadTracks/decodeTrack/decodeTracks | Existing |
| sessions and players | Rest.updateSession/getPlayers/getPlayer/updatePlayer/destroyPlayer | Existing |
| routeplanner/status and free operations | Rest.getRoutePlannerStatus/freeFailedAddress/freeAllFailedAddresses | Existing; revision-dependent |
| NodeLink connection, metrics, workers | Rest.getNodeLinkConnectionSnapshot/getNodeLinkMetrics/getNodeLinkWorkerSnapshots/terminateNodeLinkWorker | Typed contracts; legacy methods retained |
| NodeLink encode and stream | Rest.encodeTrackRemote/encodeTracksRemote/trackStream/getStreamFormats/loadStream | Existing; real seek acceptance pending |
| NodeLink lyrics, chapters, meaning | Rest.loadLyrics/loadChapters/loadMeaning/subscribeLyrics/unsubscribeLyrics | Existing |
| NodeLink groups, mix, SponsorBlock | Rest group, mix and SponsorBlock methods | Existing |
| NodeLink source health and YouTube config/OAuth | Rest.getSourceHealth/getYoutubeConfig/updateYoutubeConfig/exchangeYoutubeOAuth | Existing; review administrative contracts |
| NodeLink HLS relay | Rest.createHlsSession/getHlsPlaylist/getHlsInitSegment/getHlsSegment | Native HLS contracts implemented; real playback pending |
| NodeLink profiler HTTP/UI/file/socket | Rest.getNodeLinkProfilerStatus/runNodeLinkProfilerCommand | Typed read/status and six explicit POST actions; raw file/UI and remote inspector deliberately excluded |
| NodeLink rich media/lyrics/analysis/visualization/protected audio/AutoMix | Optional 5.4 contracts | Six open upstream proposals; fixture interoperability only |
| WebSocket playback and plugin events | Node events, nodeRaw, VoiceReceiver | Core exists; audit plugin-specific event schemas |

## Lavalink plugin catalog

| Plugin in official directory | Current client surface | Remaining work |
| --- | --- | --- |
| YouTube source | Core load/search plus four explicit YouTube plugin REST operations | Pinned plugin runtime and live provider tests |
| Google Cloud TTS | Source-based loading when advertised | Pinned runtime and credential-dependent tests |
| SponsorBlock | Native category methods and normalized events | Live skip and chapter acceptance |
| LavaSrc | Collection and track metadata views, core sources | Pin provider-specific metadata and live access |
| LavaSearch | Typed loadSearch | Pinned integration and provider acceptance |
| LavaLyrics | Typed getLavaLyrics/getCurrentLavaLyrics/subscribeLavaLyrics/unsubscribeLavaLyrics and lavaLyricsEvent | Real provider subscription tests |
| DuncteBot | Core sources | Exact source prefixes and runtime matrix |
| XM | Core encoded tracks | Actual module playback acceptance |
| Lyrics.kt | Typed getLyricsKt/getCurrentLyricsKt/searchLyricsKt | Pinned runtime and provider acceptance pending |
| Java Timed Lyrics | getJavaTimedLyrics/getCurrentJavaTimedLyrics/searchJavaTimedLyrics/searchJavaTimedLyricsGenius; LavaLyrics provider interoperability | Pinned runtime and live provider acceptance pending |
| LavaDSPX | Typed setLavaDSPX and plugin filter recovery projection | Audible effects and pinned integration |

## NodeLink plugin catalog

Cloudflare Tunnel changes server deployment rather than playback protocol. The sample plugin demonstrates custom routes, sources and filters. Client route registration now supports explicitly advertised custom plugins on both backends; see [custom backend plugins](custom-backend-plugins.md). Arbitrary unknown plugins cannot be certified without their exact contract. Maintain explicit typed integrations for public well-known APIs; use registered custom routes rather than modifying the SDK core.

## Additional upstream source review

- [LavaLyrics at 725185e](https://github.com/topi314/LavaLyrics/blob/725185e086a2bb26144c7df1c85a4f1fb82f41a0/plugin/src/main/java/com/github/topi314/lavalyrics/plugin/LavaLyricsPlugin.kt): current track GET and subscribe POST/DELETE now have separate client operations, explicit 204 semantics, guild fencing and independent capability observations. Fixture tests do not establish real lyrics delivery.
- [YouTube plugin at e41dd95](https://github.com/lavalink-devs/youtube-source/blob/e41dd95f8bd134b51e75080fb28cc805fecb431a/plugin/src/main/java/dev/lavalink/youtube/plugin/YoutubeRestHandler.java): distinct unversioned `/youtube`, `/youtube/stream/{videoId}`, `/youtube/oauth/{refreshToken}` and POST `/youtube` routes. These must not be sent to NodeLink's `/v4/youtube/*` endpoints. All four client operations implemented with independent capability keys. Administrative calls require explicit sensitive access and HTTPS (opt-in literal loopback HTTP for tests). Upstream logs may still contain secrets. Real provider/stream acceptance is not established.

## Priorities

1. Verify the exact upstream route methods, input/output and optional endpoint behavior, especially NodeLink administrative and diagnostic APIs.
2. Complete event schema and plugin version matrix; compare against stable public exports.
3. Add pinned plugin runtime tests separately from simulated payload tests. Preserve no-credentials cases as untested, not passed.
4. Keep privileged profiler/relay operations out of normal player control until the authorization and transport contract is reviewed.
5. No claim of complete API parity or release acceptance until the remaining contracts and real backend evidence are recorded.

- [Lyrics.kt at d0dfbb1](https://github.com/DRSchlaubi/lyrics.kt/blob/d0dfbb1385f528a335460d16c2dd9023de70baf5/lavalink/src/main/kotlin/LyricsRestHandler.kt): three independent GET routes, advertised plugin name `lyrics`, timed/text union, nullable line ranges, search metadata and provider absence. Unlike LavaLyrics, the current-track route ends in `/lyrics`, not `/track/lyrics`. Client fixture tests are not proof of provider or runtime compatibility.

- Typed `Rest.getBackendInfo()` and `Rest.getNodeLinkTrackStreamInfo()` are additive to preserve existing consumers of raw `/info` and `/trackstream` responses. Stream URL resolution is metadata only; provider URLs may contain credentials and are not fetched by the SDK. `NodeLinkStreamFormat` and `NodeLinkStreamFormats` are exported from the package root.

- `Rest.getNodeLinkMetrics()` supports separately configured raw, Bearer and Basic credentials, strict same-origin transport, HTTPS (explicit literal-loopback HTTP opt-in), Prometheus response validation, cancellation, and optional capability observations without treating a scrape failure as a playback outage. The upstream router may log invalid credentials; configure server-side log redaction before real use.

- `Rest.runNodeLinkProfilerCommand()` exposes the explicit POST actions `forceGc`, `cpuStart`, `cpuStop`, `heapSamplingStart`, `heapSamplingStop` and `heapSnapshot` with explicit scope and confirmation, HTTPS or literal-loopback opt-in, no redirect or retry, header-only access code and a detached acknowledgement. These operations can affect latency, memory, storage and playback; never invoke them automatically. Server-side completion is not guaranteed after timeout or cancellation. Raw heap artifacts, inspector exposure, arbitrary file access and remote debug UI remain outside the SDK. Use a controlled administrative environment.

- Typed connection diagnostics model the native disabled sentinel without triggering failover and exclude network addresses, hostnames and free-form errors. Typed single/batch track encoders validate the upstream input shape, response encoding and batch cardinality; legacy encoder methods remain available.

## Expanded pinned runtime matrix

The independent `Lavalink expanded plugin matrix` workflow boots one plugin at a time using the existing immutable Lavalink image. GitHub release metadata published SHA-256 and byte lengths for YouTube Source 1.18.2, LavaSrc 4.8.3 and DuncteBot 1.7.2. The exact release assets are verified before installation; credentials are not configured. The acceptance checks exact advertised version, typed backend inventory and a generated local WAV load. These are startup and protocol checks, not provider playback claims. LavaSearch and Lyrics.kt release assets did not advertise SHA-256 digests; they remain unpinned until independent artifact verification. See the machine-readable `tests/integration/lavalink-plugin-matrix.json`.

## Regression inventory

Pinned public API baseline: `v5.3` at `79176cb26f171bb13f6501783651bd21101346a6`. The current reference retains all 284 declaration headings and all method names of seven core public classes (Rest, Node, Player, Manager, Filters, Track, Queue). This is a removal guard, not proof of signature or behavior equivalence; strict consumer fixtures and package tests are separate. The independent native route baseline checks 36 extension operations, including the optional proposed `loadmedia`, for method, path, transport and rejection on Lavalink. Core Lavalink routes are covered separately by protocol and backend integration tests. Raw profiler files, inspector endpoints and server UI are deliberate exclusions.

- Java Timed Lyrics [1.6.6 standalone REST source](https://github.com/DuncteBot/java-timed-lyrics/blob/1.6.6/src/main/java/me/duncte123/lyrics/lavalink/RestHandler.java) advertises `java-lyrics-plugin` and uses `/v4/lyrics/search?query=...&source=youtube|genius`, distinct from Lyrics.kt. YouTube results are a list of video IDs; Genius returns text lyrics and requires operator configuration. Four separate capability keys prevent cross-plugin routing. The `java-lavalyrics` provider module is not a standalone REST API.

The expanded matrix also pins XM 0.2.8 and Java Timed Lyrics 1.6.6 (standalone and separate LavaLyrics provider variant). XM uses an original generated MOD fixture, not copyrighted music. The standalone Java plugin tests the real current-track no-track route without provider credentials; the provider variant is installed together with pinned LavaLyrics 1.1.0 and never alongside the conflicting standalone plugin. The initial run passed Java standalone; XM failed acceptance and Java LavaLyrics failed startup. See [run 45936637301](https://github.com/SebasLoadJs/NyxLink/actions/runs/45936637301). The Java provider's compile-time LavaLyrics revision `7d60077` and release tag `1.1.0` resolve to the same source tree; binary compatibility and Spring wiring still require evidence. No upstream defect is inferred solely from these failures.

Evidence: [expanded three-profile matrix passed](https://github.com/SebasLoadJs/NyxLink/actions/runs/45934539206) at `573492ad61dfbf996cb16c168c20fe48bd3c85fd`; baseline LavaLyrics/SponsorBlock integration passed in [Validate NyxLink](https://github.com/SebasLoadJs/NyxLink/actions/runs/45934602917) at `28bc4deede427298cefc90bc01dbc1e41b6a693e`. New XM/Java profiles are not covered by that historical evidence.

## Artifact provenance discovery

The remaining four plugins are listed in `tests/integration/plugin-artifact-candidates.json`: exact release assets for LavaSearch 1.0.0, Lyrics.kt 2.6.1 and Google Cloud TTS 1.0.1, and the documented JitPack coordinate for LavaDSPX 0.0.5. A separate workflow observes SHA-256/size with bounded HTTPS transfers, and compares Maven mirrors where known. It never installs, extracts or executes candidates, and a hash observation alone is not authenticity proof or approval. Pin reviews and runtime profiles are separate steps; no candidate is automatically promoted.

[Artifact audit run 45940019041](https://github.com/SebasLoadJs/NyxLink/actions/runs/45940019041) observed identical bytes/SHA-256 for the GitHub and official Maven artifacts of LavaSearch 1.0.0 and Lyrics.kt 2.6.1. These two reviewed pins are admitted to the isolated lab; the comparison is not a cryptographic publisher signature. Google Cloud TTS and LavaDSPX remain single-source observations and are not executed yet. [Diagnostic matrix run 45939969449](https://github.com/SebasLoadJs/NyxLink/actions/runs/45939969449) refined the remaining failures to `PLUGIN_REQUIRED_BEAN_MISSING` (Java LavaLyrics) and `PLUGIN_XM_LOAD_EMPTY` (XM). No passing status is assigned to them.

Evidence at `2a0aab2`: [expanded matrix run 45940129286](https://github.com/SebasLoadJs/NyxLink/actions/runs/45940129286) passed the two mirror-matched additions LavaSearch and Lyrics.kt. XM and Java LavaLyrics still fail. XM now compares the same original MOD fixture over HTTP and a read-only mounted local file; local source is enabled only in that isolated test profile. Java startup diagnostics distinguish fixed known dependency classes, without raw logs. These diagnostic additions are not passing results.

The Java provider requires an `AbstractRoutePlanner` bean; upstream Lavalink 4.2.2 only creates it when the rate-limit block contains IP ranges. The isolated Java provider profile now uses a loopback-only range and does not test remote provider access. XM's previous result was empty for both local/HTTP; the MOD fixture was independently recognized by FFprobe/libopenmpt (7.68 seconds). The lab adds an original XM fixture and a direct REST observation to distinguish SDK behavior from the server. Results remain pending.

The final two catalog entries are now explicit experimental profiles. Google Cloud TTS 1.0.1 (upstream plugin-api 0.9.0, exact descriptor `Google Cloud TTS`) and LavaDSPX 0.0.5 (JitPack coordinate from upstream README, exact descriptor `lavadspx-plugin`) use SHA-256/size observed in run 45940019041. They are single-source pins, not publisher-signed or mirror-verified; reviewed admission is restricted to the disposable lab with no provider credentials or production access. TTS is installation/protocol only, no synthesis. DSPX additionally exercises the high-pass REST control; this does not establish audible filter output. The old artifacts may be incompatible with modern Lavalink. No provider acceptance or passing result is claimed until CI runs.

Latest runtime evidence: [matrix 45941330526](https://github.com/SebasLoadJs/NyxLink/actions/runs/45941330526) at `25b275d` passed nine of ten expanded profiles (including the Java LavaLyrics provider, Google TTS installation, and DSPX filter control); with the two baseline plugins this covers ten of eleven catalog entries. XM remains failed. [Validate NyxLink](https://github.com/SebasLoadJs/NyxLink/actions/runs/45941330538) and the other five non-matrix workflows passed. Provider credentials, audible DSP and voice remain separate acceptance criteria.

The additive `getNodeLinkChapters` and `getNodeLinkMeaning` methods validate native REST payloads (array vs `meaning`/`empty` envelope), use bounded same-origin reads, reject stale session results, and preserve legacy methods. Provider meaning data remains JSON rather than inventing a fixed schema that the route does not guarantee; HTTP errors remain errors. See pinned [chapters](https://github.com/PerformanC/NodeLink/blob/86c6a00d022cbf1cafdbc5eea39a2b7033637485/src/api/loadChapters.ts) and [meaning](https://github.com/PerformanC/NodeLink/blob/86c6a00d022cbf1cafdbc5eea39a2b7033637485/src/api/meaning.ts) contracts.

XM diagnostics now execute native REST before SDK for each of the three generated tracker cases, preserving independent sanitized outcomes even when one probe times out or throws. A failed tracker probe still fails the matrix; installation and WAV load alone do not count as XM format acceptance.

The additive `exchangeNodeLinkYoutubeOAuth` returns a strict token projection and validates expiration, token fields and metadata; `exchangeYoutubeOAuth` keeps its legacy raw shape, now with cancellation and timeout options. Both use the same POST-only transport and sanitize cancellation reasons. Credentials remain sensitive and must not enter logs. No real provider OAuth exchange was performed.

At `8347b34`, [matrix 45942849669](https://github.com/SebasLoadJs/NyxLink/actions/runs/45942849669) again passed nine expanded profiles; XM returned failures for all six wire/SDK tracker probes. This does not establish a plugin defect by itself. The next run reports a restricted container status/exit code/OOM flag and fixed transport error classifications, without retaining raw logs. The Node 22/24 validation jobs passed their tests but failed the generated-reference equality gate; the new export headings are placed in generator sort order without weakening that gate.

Node-scoped LavaLyrics reads now reject stale responses after backend/socket/session replacement or manager shutdown and disallow redirects, consistent with the previously fenced player-scoped methods. Previously a late 204 could resolve as null even though the adapter had changed. This intentional safety change preserves public method signatures.

At `cc6531c`, [matrix 45948300231](https://github.com/SebasLoadJs/NyxLink/actions/runs/45948300231) confirmed that the first direct native MOD request closed the socket and the Lavalink container exited with code 139, without OOM. Subsequent probes could not connect. This is a native-process failure before NyxLink participates; the exact crashing component still requires diagnosis. The separate validation jobs reported zero test failures but the reference equality gate remained red. All 358 declaration sections are now sorted using the generator's own locale comparator, and the strict gate reports the first public-text mismatch rather than only a generic error.

XM acceptance now uses three independent disposable containers (HTTP MOD, local MOD, HTTP XM). A server crash in one format no longer invalidates the other format's measurements. Each direct request precedes the SDK request; the latter is explicitly not run when the process has exited. JVM fatal-frame diagnostics classify only known native library names, never publish fatal logs. All failed probes remain failed; no bypass or production plugin patch is included.

Lavalink Prometheus scraping now supports an optional timeout/cancellation argument, bounded metric-name queries, strict response media type, no redirects/retries, and backend/session fencing. HTTP errors are sanitized and remain errors; diagnostic availability does not affect playback health. This preserves the legacy nullable result and adds no new public export.

At `432935b` all seven non-expanded-matrix workflows passed, including strict public reference equality and Node 22/24 package validation ([run 45948900508](https://github.com/SebasLoadJs/NyxLink/actions/runs/45948900508)). The [expanded matrix](https://github.com/SebasLoadJs/NyxLink/actions/runs/45948900581) passed nine plugin profiles, but all three independently isolated XM probes crashed in `LIBXMP` (exit 139, no OOM) on direct server REST, before SDK requests. XM 0.2.8 on the pinned Lavalink 4.2.2 image is not certified; see [XM compatibility incident](xm-native-compatibility.md). The standalone Lyrics.kt and Java Timed Lyrics plugins register overlapping routes; the SDK now rejects ambiguous installations rather than silently selecting a provider. The separate Java LavaLyrics provider remains distinct.

Capability registration now snapshots the input sets rather than retaining a mutable shared detection set. Ambiguous standalone lyrics plugin routes are explicitly unavailable in the adapter registry as well as at the request boundary; plugin presence is still advertised separately. This prevents node selection or Aurora diagnostics from presenting ambiguous provider routes as supported.

The shared NodeLink JSON extension transport now captures backend/socket/session before awaiting guild ownership, rejects stale acknowledgements and errors, and never follows redirects or retries. This closes a race where a previously constructed session URL could be used after the lease check completed on a replacement session. LavaSearch uses the same origin/timeout fencing. No public declaration changes.

Redis 7 integration at `bc582fb` exposed a regression in the new extension transport: the capability assertion ran before the lost-lease check, hiding the lease error. The lease check is again prioritized for guild mutations, while the backend/socket/session snapshot is still captured before the await and checked afterward. The original Redis integration assertion is unchanged and a targeted regression test covers zero transport/capability calls after lease failure. See [run 46084749215](https://github.com/SebasLoadJs/NyxLink/actions/runs/46084749215). Other general validation, protocol, CodeQL and endurance workflows passed on that revision; XM remains the external matrix blocker.


### Stream gateway observation

Native NodeLink ICY radio metadata and EternalBox Info/Jump now have validated typed observations through `nodeLinkStreamEvent` (or `readNodeLinkStreamEvent` for raw messages), with legacy events unchanged. Wire beat indices and nullable station fields are retained without treating them as position or queue events. Live stream acceptance is still separate from synthetic contract tests.


Core failure gateway payloads (TrackExceptionEvent, TrackStuckEvent, WebSocketClosedEvent) now validate fields that drive recovery against released Lavalink/NodeLink contracts and fence actions to the current node, player and playback generation. Legacy raw events and valid signatures remain unchanged. Exact correlation is not possible for legacy omitted-track events; live voice recovery remains an acceptance gate.

### NodeLink 3.10 native filter inventory

The pinned [filter type definitions](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/typings/playback/filters.types.ts), [processor registry](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/processing/filtersManager.ts), and [player update](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts) establish four additional native filter names: `reverb`, `flanger`, `phonograph`, and `tesseract`. NyxLink exposes typed setters, retains desired settings across compatible recovery, and omits them from Lavalink recovery payloads; explicit unsupported capabilities reject normal apply. The gateway projection preserves spatial x/y/z, compressor makeupGain, phaser delay and the lowercase lowpass alias. The [Lavalink 4.3.0 protocol definition](https://github.com/lavalink-devs/Lavalink/blob/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/protocol/src/commonMain/kotlin/dev/arbjerg/lavalink/protocol/v4/filters.kt) does not declare the four native effects. NodeLink per-effect animation requests, internal alpha/smoothing state, tape/scratch actions, raw REST controls and audible DSP acceptance are separate work; a type declaration alone does not prove a working processor. Tests added here exercise client payloads, not audible audio.

### Native per-effect filter animation (NodeLink 3.10)

All 19 registered native processors extend [AnimatableFilter](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/filters/AnimatableFilter.ts). `Filters.apply({ transitions: { timescale: { durationMs: 500, curve: 'sinusoidal' } } })` adds detached wire metadata to active filter settings; equalizer uses the native `{ bands, transition }` representation. Curves are linear, exponential and sinusoidal; duration is a nonnegative safe integer (zero requests an instant update). Explicit animation is rejected on Lavalink, unknown backends and explicitly unavailable capabilities even when compatible-only mode is requested. Only present filters can be animated; native automatic removal transitions and server-configured defaults remain backend behavior. Request metadata is not retained in NyxLink recovery state; NodeLink may retain/merge the last transition in its server state, and audio animation progress depends on PCM processing. This does not certify audible behavior, protected processing or client-side animation on Lavalink.

### Native fading modes (NodeLink 3.10)

The pinned [REST player handler](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.ts) sanitizes fading in the player PATCH route. The [runtime](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts) uses the modes volume, tape, scratch and both (volume + tape) at trackStart, trackEnd, trackStop, seek, pause and resume, with event-specific scratch styles and fallbacks. The typed extended player update accepts these modes, pause/resume, and ducking enabled/targetVolume while preserving the stable CommonPlayerUpdate, NodeLinkPlayerUpdate and PlayerUpdatePayload declarations and method overloads. Values are validated before transport; compatible-only recovery suspends the whole native fading preference on Lavalink. Tape and scratch are not separate REST routes or registered filter effects. The server's volume and tape processors accept different curves; not every scratch style is used by every event, and seek/resume select their own start effect. Native defaults, effective audio ramps, protected-source exclusions, actual pause timing and audible effects require runtime acceptance.

### RoutePlanner released REST parity

The pinned [Lavalink 4.3.0 handler](https://github.com/lavalink-devs/Lavalink/blob/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/LavalinkServer/src/main/java/lavalink/server/io/RoutePlannerRestHandler.kt) and [NodeLink 3.10.0 route](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/routeplanner.ts) expose the same three paths but disagree on ipBlock.size: Lavalink returns a decimal count of addresses as string; NodeLink returns its configured block count as number, with strategy and null compatibility fields. `getRoutePlannerSnapshot` returns a discriminated validated copy and distinguishes actual 204 disabled Lavalink state from 200 JSON null. The strict `freeRoutePlannerAddress` and `freeAllRoutePlannerAddresses` methods require a 204 acknowledgement, propagate HTTP failures, reject DNS names and do not retry; existing legacy methods are unchanged for compatibility. A 204 confirms the server acknowledged the operation, not that a specific address was previously marked. All new requests are bounded and fenced to current node/session/socket/backend. No actual planner configuration or production bans were changed. Local fixture coverage only; configured planner runtime acceptance remains separate.

### Session and player REST contract completion

The pinned [Lavalink session handler](https://github.com/lavalink-devs/Lavalink/blob/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/LavalinkServer/src/main/java/lavalink/server/io/SessionRestHandler.kt) and [NodeLink session handler](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.ts) allow independently omitted resuming/timeout fields. Strict `patchSession` preserves omissions, rejects nonpositive/noninteger Lavalink timeouts, preserves NodeLink zero/fractional seconds, requires HTTP 200 and matches supplied fields against the acknowledgement. An empty patch is a no-op native read, not a separate GET endpoint. Legacy updateSession keeps its existing rounding/disable semantics and no longer retries automatically; the Node resume scheduler owns retries. Legacy player reads and session updates reject stale node/session/socket/backend/registration results. New `getPlayerSnapshot` and `getPlayerSnapshots` expose a validated detached observation using the existing player GET paths, preserving idle null tracks and excluding Discord voice credentials, opaque encodings and arbitrary plugin/user metadata. They reject HTTP failures and duplicate guild identities, unlike legacy nullable reads; player state is an observation, not a recovery instruction. Native visualization/analysis use the existing telemetry reader; no voice traffic or provider media was fetched. Full CI and live acceptance remain separate.


### Player PATCH selector and timing semantics

The pinned [NodeLink 3.10.0 player route](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.ts) rejects truthy deprecated encodedTrack and does not use encodedTrack:null to stop. NyxLink normalizes deprecated encodedTrack and identifier into the v4 track descriptor before either adapter transports them. It rejects conflicting selectors and malformed primitives and canonicalizes startTime to position (explicit position wins). Lavalink 4.3.0 uses integer position/volume and positive integer endTime; NodeLink accepts finite fractional values and zero endTime. Null endTime remains a wire value, not proof of marker removal or audible clipping. Next-track null and encoded:null normalize to a clear; the extensible low-level Rest API also accepts an identifier-only next-track selector. High-level Player requires a resolved encoded track for preloading so it can correlate events and reservations; use setNextTrack for that workflow. NoReplace must be boolean. High-level Player rejects acknowledgments from detached node/session/socket/backend/registration identities. Opaque plugin fields remain intact. Live audio acceptance is separate from contract tests.


### Player PATCH cancellation compatibility

Raw Player updates reject typed `PLAYER_OPERATION_CANCELLED` when their node/session/socket/backend/registration changes, including a stale transport rejection. The higher-level `seek` and `restart` keep their existing cancellation return values (the Player and false, respectively); they do not publish stale seek state, restore tracks or emit playerResumed from the detached context. Real backend failures in an unchanged context remain errors. Runtime audio validation is separate.


### Backend CPU semantics and scheduling telemetry

Pinned [Lavalink 4.3.0 StatsCollector](https://github.com/lavalink-devs/Lavalink/blob/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/LavalinkServer/src/main/java/lavalink/server/io/StatsCollector.kt) sends a CPU utilization ratio, while [NodeLink 3.10.0 getStats](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/utils.ts) sends the one-minute OS load average. NyxLink preserves both raw values; system-load selection, weighted scoring, penalties and health compare utilization for Lavalink with load average divided by logical cores for NodeLink. This is a scheduling-pressure heuristic, not identical CPU utilization; it may exceed 100%. Missing/invalid NodeLink cores mean unknown pressure rather than idle. Health reports the metric via cpuMetric. REST, gateway and probe now reject malformed statistics instead of replacing the previous healthy snapshot; legacy partial aggregate fields remain accepted when the minimum measurements are valid. Negative Lavalink frame deficit is legitimate. Native detailed counters and expected frames are preserved; malformed known fields are rejected. A probe cannot publish a detached backend's statistics. No automatic migration or measured performance gain is implied.


### Circuit recovery and connection identity

The circuit breaker now tracks connection context separately from its failure/probe generation. Closing, opening, destruction and replacement ready sessions detach outstanding protected requests; open cooldowns are preserved and a detached probe releases its slot. Older transport outcomes cannot reset counters, extend Retry-After, close the breaker or release a replacement probe. All seven circuit-wrapped REST operations pass an identity guard (node registration, backend, socket and session), including when the breaker is disabled; stale transport results reject with NODE_REQUEST_CANCELLED. Known response validation happens before considering a probe successful. Protected load/player requests reject missing acknowledgements rather than treating them as healthy; legacy unprotected nullable responses remain compatible. This is cancellation of SDK observation, not proof of cancelling an already-executed server action. Constraint fixtures now model the released NodeLink load average using a real core count and equivalent normalized pressure. Real outage and audio acceptance remain separate.


### Recovery admission and destination pressure

NyxLink now reserves a local destination slot synchronously before each bounded failover transfer and releases it exactly once on success, failure or cancellation. Player-count based selection adds the local pending and recently acknowledged arrivals to the reported player count as a conservative scheduling hint, never modifying native stats or claiming the estimate is a measured count. Successful arrivals remain until a new stats sample, connection identity change or two minutes after the latest arrival; pending reservations survive new samples but not a replaced connection. Unknown/equal player costs use fewer reservations as a tie-break. Explicit priority, random and non-player strategies retain their ranking; playingPlayers uses the reservation hint only for equal costs. Hard backend, feature, region and circuit constraints and the existing per-manager concurrency/queue budget remain in force. Known stale/future stats no longer win legacy measured strategies; untimestamped caller-provided stats retain compatibility. This is local to one SDK process and cannot see other clients or guarantee target capacity. No extra polling, retained player references, timers or automatic migrations were added.

Compatibility: the original one-argument circuit run declaration is retained as an overload; LavaSearch keeps its session-change diagnostic. Detached SponsorBlock responses explicitly reject NODE_REQUEST_CANCELLED rather than returning a stale read; inventory is still untouched.


### Optional destination recovery admission

`options.node.recoveryConcurrencyPerNode` accepts an integer 1–100, captured alongside the manager's existing recovery queue/concurrency limits on first failover. It is opt-in (undefined means no additional cap). The reservation limits concurrent automatic inbound transfers per node object and remains held until that transfer settles, even if its session changes; it is not a limit on total server players or measured backend capacity. Saturated nodes are temporarily excluded from selection. If another eligible destination exists, normal requirements and recovery ranking apply; if only saturated eligible destinations exist, the operation waits for a release without consuming an attempt. A new user intent aborts admission waiting. Failures and cancellation release the reservation, and hard requirements are rechecked before a subsequent transfer. Waiting uses bounded manager recovery slots and event-driven notification, with no polling or extra network traffic. It does not coordinate multiple SDK processes, constrain direct user transfers, or guarantee throughput; waiting within an active recovery slot can delay later queued work. The default retains the previous behavior. No new real-world capacity claim.


### Sustained-load indicators (advisory)

NyxLink now observes accepted, fresh WebSocket statistics and installed REST probe snapshots without adding timers, polling or audio traffic. `node.loadTrend` and `manager.nodes.getLoadTrends()` expose detached, credential-free evidence: observing, healthy, elevated, degraded, recovering or unknown. The policy samples at least 30 seconds apart, uses the configured CPU/memory overload thresholds (early warning at 85% of either threshold), and requires three separated elevated/overloaded observations to confirm a warning/overload, plus two below-warning observations to clear a latched degradation. Stale data, changed thresholds, unknown backend identities and replaced sessions reset the evidence. Rapid repeated probes cannot satisfy confirmation; newer below-threshold metrics immediately suppress the advisory rebalanceCandidate flag even before hysteresis clears. NodeLink uses load-average pressure per core rather than CPU utilization. These are deterministic observations, not a statistical prediction or an autonomous migration; no player is moved by reading or recording a trend. Existing autoRebalance behavior is not activated by this change. The actual migration policy must separately account for destination eligibility, capacity, ownership, cooldown and audible interruption.

- NyxLink-native automatic maintenance: opt-in conservative rebalance for idle/paused players, only to same-backend destinations with confirmed healthy trends and current headroom. No new backend endpoints or gapless-playback claims.

- NyxLink-owned rebalance observability: terminal outcome event, detached aggregate stats and authenticated private metrics; no upstream API changes.

- NyxLink active Lavalink maintenance policy uses admitted gateway position updates, exact playback identity and conservative eligibility; no new backend routes. NodeLink remains idle/paused only for automatic maintenance pending native transition/mixer validation.

- NodeLink-native active maintenance uses the released player and mix-list reads with cancellation and a two-second deadline, verifies simple audio state, and remembers explicit ducking intent. No new backend endpoints claimed.

## 2026-12-29 — exact released route inventory refresh

Official latest release metadata still identifies Lavalink 4.3.0 and NodeLink 3.10.0. The current NyxLink branch manifest is 5.4.0-dev.1. Reviewed the 32 route modules (excluding the router index) under the [immutable NodeLink release](https://github.com/PerformanC/NodeLink/tree/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api) and the five Lavalink REST handler families under its [immutable release](https://github.com/lavalink-devs/Lavalink/tree/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/LavalinkServer/src/main/java/lavalink/server). This is a route inventory, not a complete provider, event or behavioral audit.

| Module family | SDK disposition |
| --- | --- |
| version, info, stats, loadTracks, decodeTrack, decodeTracks, sessions, players, routeplanner | Common and released typed REST contracts |
| encodeTrack, encodedTracks, trackstream | Native typed encoding and metadata |
| loadStream | POST audio/formats, new explicit decoded HEAD metadata; GET alias and OPTIONS not separately exposed |
| hls | Playlist/session/init/segment; aliases equivalent; HEAD metadata remains separate work |
| loadLyrics, loadChapters, meaning, player lyrics subscribe | Native typed discovery/subscription |
| groups, mix collection/item, sponsorblock | Typed native player/session operations |
| connection, metrics, workers, source health | Typed diagnostics and explicit administrative worker termination |
| youtube config/oauth | Typed explicit administrative operations; OAuth POST rather than token in query |
| profiler | Typed status and explicit bounded command subset |
| profiler.file, profiler.socket, profiler.ui | Intentionally excluded; server-owned administrative surface |

The newly added HEAD route is verified by a specific transport test; the historical November route baseline is preserved unmodified. No new provider or audible acceptance is inferred.

### HLS HEAD tranche

The three canonical released HLS HEAD resource operations are now implemented with an independent `hls:head` capability, verified MIME and bounded length. HEAD aliases and HTTP OPTIONS remain equivalent routing/CORS rather than separate SDK operations. Segment HEAD requires explicit permission for native preparation; no claim is made that it only inspects cached state. The earlier inventory's pending HLS HEAD item is superseded by this implementation, pending CI.

## Released gateway inventory — Lavalink 4.3.0 and NodeLink 3.10.0

| Wire family | SDK coverage |
| --- | --- |
| ready, stats, playerUpdate | Common validated dispatch and backend stats projection |
| TrackStartEvent, TrackEndEvent, TrackExceptionEvent, TrackStuckEvent, WebSocketClosedEvent | Common lifecycle and recovery, track/owner fencing |
| SponsorBlockSegmentsLoadedEvent, SponsorBlockSegmentSkippedEvent | Typed native SponsorBlock projection; plugin-specific Lavalink events separate |
| VolumeChangedEvent, SeekEvent, PauseEvent, PlayerCreatedEvent, PlayerDestroyedEvent, PlayerReconnectingEvent, PlayerConnectedEvent | Existing legacy dispatch plus new detached native control observation |
| ConnectionStatusEvent, FiltersChangedEvent | Legacy connection status and verified filter projection; transitional status does not imply disconnect |
| MixStartedEvent, MixEndedEvent | Validated mixer dispatch |
| EternalBoxInfoEvent, EternalBoxJumpEvent, StreamMetadataEvent | Typed stream observations |
| SourceHealthSnapshotEvent, SourceHealthChangeEvent | Typed node-local monitor |
| LyricsFoundEvent, LyricsLineEvent, LyricsNotFoundEvent | Typed released NodeLink projection and LavaLyrics plugin interoperability |
| WorkerFailedEvent | Existing guarded compatibility recovery; not part of the 24 declared GatewayEvents entries |

The source inventory matches names, not end-to-end runtime production of all events. Raw/legacy observer payloads may contain credentials and should not be logged; the new control observation is a deliberately detached selected field view. Actual Discord voice, provider and worker failover evidence remains separate.


### NyxLink migration destination readback and stable SDK compatibility

The opt-in `options.node.verifyMigrationTarget` verifies remote player settings before migration ownership is finalized. This does not introduce new upstream routes. Verification failure uses the existing `restart-rejected` reason code; the optional `targetVerification` property supplies the finer-grained outcome without widening the public 5.3 reason-code union. The released server protocol test now injects a volume change on the destination server after the normal restore PATCH and reads the real player response. Either a confirmed mismatch or a concurrent gateway-driven cancellation must retain the source and roll back the target. It exercises both pinned releases without Discord voice or audible playback; successful strict handoffs with live voice are not certified by this test.

## Pinned release inventory enforcement — 2026-12-29

The machine-readable [released inventory](../tests/fixtures/released-backend-api-inventory.json) supersedes the earlier November route names and informal family totals for the **native released** scope. It records upstream commit and source blob identity, individual method/path pairs, SDK entry points, and explicit exceptions. The test suite ties the inventory to the release image pins, public Rest methods, native extension catalog resolution/backend gating, and declared gateway names. It is a static contract guard, not a live upstream crawler or a guarantee of wire behavior.

| Pinned backend | Source modules/handlers | SDK rows | Partial rows | Alias rows | Excluded rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| Lavalink 4.3.0 | 7 | 15 | 0 | 0 | 0 |
| NodeLink 3.10.0 | 32 | 53 | 1 | 5 | 10 |

Rows are method/path or explicitly distinguished query variants; aliases and CORS entries are not additional SDK features. The NodeLink router and gateway declaration are pinned separately. Three NodeLink modules (profiler file, UI and socket) are deliberately not exposed. Raw diagnostic access, OAuth GET query credentials, HTTP OPTIONS and unsupported HEAD variants are not silently counted as complete. The default metrics path and deliberate SDK restrictions are identified. `/v4/loadmedia` remains an optional experimental extension but is **absent** from the pinned NodeLink 3.10.0 source route tree; it is tracked separately rather than counted toward released coverage. All 40 SDK extension operations (39 released plus one experimental) are accounted for. Gateway name checks include the declared 24 NodeLink names and 8 Lavalink core names, with separate entries for NodeLink lyrics and protocol operations; this is not runtime delivery evidence. Plugin-specific, provider, actual voice and audible acceptance remain separate from the native inventory.

### Configured Lavalink Prometheus endpoint

`Rest.getLavalinkMetrics(names, { endpoint: '/internal/metrics' })` now covers the operator-configured `metrics.prometheus.endpoint` of Lavalink 4.3.0, retaining the default `/metrics` for existing clients. Only explicit literal same-origin paths are allowed; no URL, traversal, encoded or pattern-based paths, query or fragments. Existing timeout, abort, backend/session ownership, response MIME and redirect restrictions remain. This adds support for the configured route, not a new upstream route or a claim that optional metrics are enabled on every node. The released server lab exercises a configured custom path; pending CI.

### Native HLS HEAD session creation

The pinned NodeLink HLS handler creates a session from an encoded track before selecting the playlist, init or media action, including HEAD. The opt-in `createHlsSessionResourceInfo(encodedTrack, resource, { allowSessionCreation: true })` now exposes all three canonical HEAD operations for a fresh isolated session and returns its ID plus validated representation metadata. The old `getHlsResourceInfo` continues to probe only an existing session. Segment generation still requires resource-level `allowPreparation: true`. The SDK requests no response body, does not retry, does not claim HEAD is side-effect-free, and does not guarantee cleanup of a session created before a timeout; the server owns session expiry. The release lab compares headers to subsequent GETs on the created sessions. No live Discord or audible acceptance is inferred.

### Source-aware loadstream HEAD

NodeLink 3.10.0 also supports HEAD `format=formats` and `format=passthrough`. `getNodeLinkSourceStreamInfo` implements their selected representation metadata with explicit `allowSourceResolution: true` because the server can resolve providers and query an HTTP origin. The formats variant returns JSON length, not the format list; call `getStreamFormats` for the latter. Passthrough validates the marker, selected MIME and metadata, HTTP range framing, and whether the range was applied. A 200 response to a Range request is not proof of seek, and a provider-advertised seekable flag is not audible verification. A suffix response with unknown total is deliberately rejected. No raw headers, provider URLs or audio body are returned. Existing decoded HEAD retains its behavior. The pinned release lab checks formats and HTTP fixture passthrough, pending CI.

### Bounded native profiler SSE

NodeLink 3.10.0 GET profiler SSE status is now available through `collectNodeLinkProfilerSnapshots` with explicit streaming permission, 2–10 samples, 700–15000 ms interval, at most 60 s wall budget, and bounded frame/total bytes. The SDK disables the server's optional recurring allocation sampling (`allocEveryMs=0`), validates/project snapshots and warning codes, and removes raw messages, paths and arbitrary fields. It closes the client stream on completion/abort/failure without automatic reconnect. Server-side cleanup still depends on the upstream close handler, especially if the client disconnects before initial collection completes. Single snapshots use the existing GET status API. Remote inspector, raw files/UI, allocation sampling over SSE, and composite administrative actions are not silently exposed. Real pinned lab support is pending CI.

### Profiler POST action-level closure

The native handler accepts eleven named actions: six individual diagnostic actions, two composite sequences (`all`, `allocTop`), read-only `status`, and inspector open/close. The SDK now wraps both composite sequences with explicit resource-impact permission, scope and confirmation, and requires separate permission for `allocTop` to stop an already-active sampling session. It validates each step, reports partial failure honestly and never returns raw profile paths, callsites or inspector URLs. Absolute client timeout/abort never implies server rollback; do not automatically retry. The existing individual command now rejects unknown option keys instead of silently ignoring a worker selector. POST status is represented by the existing GET status equivalent. Both inspector actions and upstream worker-selector fallback remain intentional exclusions. Accordingly the POST row remains partial **by design**, not an unfinished route; the action inventory classifies all eleven variants (8 SDK, 1 alias, 2 excluded). The released lab checks allocation sequence acknowledgements on a disposable master; the heavier all sequence is covered by deterministic fixtures, not an audible or production acceptance claim.
