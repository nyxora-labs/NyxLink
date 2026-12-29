# NyxLink — dual-backend API parity and innovation roadmap

## Baseline and acceptance

Official sources: [Lavalink 4.3.0](https://github.com/lavalink-devs/Lavalink/tree/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133), [NodeLink 3.10.0](https://github.com/PerformanC/NodeLink/tree/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10). See [release profiles](released-backends-2026-12.md) and [existing inventory](backend-api-coverage.md). Do not conflate source presence, SDK support, simulated tests, real endpoint acceptance, provider access and audio heard in Discord.

For every operation track method/path, request options, response variants, HTTP status, auth/config requirements, backend/plugin version, WebSocket schema, capability policy, unit test and pinned integration result. Preserve public 5.3 signatures unless a deliberate SemVer decision is approved. No automatic publishing.

## P0 — protocol and API parity

| Official contract family | Next acceptance work |
| --- | --- |
| Lavalink tracks, players, sessions, info, version, stats, route planner | Versioned request/response audit, empty result envelopes, frame statistics, voice endpoints, session timeout, real contract tests |
| Lavalink WebSocket ready, playerUpdate, stats, event (track start/end/exception/stuck, voice WS closed) | Event schema and sequencing; reconnect, shutdown, stale session fencing |
| NodeLink core tracks, encode/decode, sessions, route planner, info/stats/version | Native shape/metadata, detailed stats, source prefixes, pagination/limits and rate limiting |
| NodeLink loadStream/trackstream/HLS | Raw/WAV/original/formats, byte ranges, 416/429, cancellation, unknown-duration native seek, HLS segments and lifetime |
| NodeLink groups and player extensions | Crossfade, AutoMix, mixer, preloading, audio track preferences; native events and cleanup |
| NodeLink lyrics, chapters, meaning, SponsorBlock, subscription | Optional source controls, payload variants, lifecycle, provider tests |
| NodeLink connection, metrics, workers, source health, YouTube configuration/OAuth | Privileged transport boundaries, disabled/config-dependent behavior, bounded payloads, redaction |
| NodeLink profiler | Only explicitly supported administrative operations; raw file/UI/inspector access is not normal playback SDK functionality |
| NodeLink WebSocket | Inventory actual released ops, event fields, voice receiver/live chat opt-in; extension event compatibility |

### Released NodeLink source inventory

The following 33 TypeScript files under the pinned `src/api/` tree are the starting inventory, not a certification of every route or HTTP method. Routing, aliases and methods must be checked in the handler and router. Experimental proposals must be tracked separately from officially released APIs.

- `src/api/connection.ts`
- `src/api/decodeTrack.ts`
- `src/api/decodeTracks.ts`
- `src/api/encodeTrack.ts`
- `src/api/encodedTracks.ts`
- `src/api/hls.ts`
- `src/api/index.ts`
- `src/api/info.ts`
- `src/api/loadChapters.ts`
- `src/api/loadLyrics.ts`
- `src/api/loadStream.ts`
- `src/api/loadTracks.ts`
- `src/api/meaning.ts`
- `src/api/metrics.ts`
- `src/api/profiler.file.ts`
- `src/api/profiler.socket.ts`
- `src/api/profiler.ts`
- `src/api/profiler.ui.ts`
- `src/api/routeplanner.ts`
- `src/api/sessions.id.groups.ts`
- `src/api/sessions.id.players.id.lyrics.subscribe.ts`
- `src/api/sessions.id.players.id.mix.id.ts`
- `src/api/sessions.id.players.id.mix.ts`
- `src/api/sessions.id.players.id.sponsorblock.ts`
- `src/api/sessions.id.players.ts`
- `src/api/sessions.id.ts`
- `src/api/sources.health.ts`
- `src/api/stats.ts`
- `src/api/trackstream.ts`
- `src/api/version.ts`
- `src/api/workers.ts`
- `src/api/youtube.config.ts`
- `src/api/youtube.oauth.ts`

## P1 — plugins, sources and shared architecture

- Audit the official Lavalink plugin catalog (YouTube Source, LavaSrc, LavaSearch, LavaLyrics, Lyrics.kt, Java Timed Lyrics, SponsorBlock, LavaDSPX, DuncteBot, Google Cloud TTS, XM). Pin exact artifacts and separate installation, protocol and authorized provider tests. Preserve the existing XM native crash incident; do not bypass it.
- Inventory NodeLink sources, search modifiers, extension routes, metadata, version and configuration gates.
- Improve current backend adapters and capability registry; prefer native APIs where contracts differ. No Native Voice, no forced framework, no fabricated fallback.
- Extend existing routing/recovery (eligibility, source health, regions, admission, drain, ownership and rollback); prove migration with both backends.
- Extend current track resolution, normalized metadata (artwork, ISRC, authorized motion artwork and lyrics where exposed), queue and playback state/timeline. Never retrieve protected provider media to reconstruct it.

## P2 — own features and ecosystem

- Evaluate competing clients for developer experience, reliability, performance and API design; implement original solutions.
- Extend Aurora logging, diagnostics, metrics, bounded telemetry and host-managed observability without a mandatory dashboard or server.
- Improve extension hooks for adapters, resolvers, storage, node selection, queue policy, autoplay, telemetry and connectors; preserve lightweight default.
- Add upstream release/contract monitoring, additive types, fixtures, changelog and documented API capability matrix.

## Release gates

Preserve existing regression, package and generated reference checks; run per-version protocol/extension/plugin tests, Redis, security/static analysis, endurance and authorized real Discord voice/listening tests. Record failure and untested cases explicitly. Release candidates and stable publication remain separately authorized; see [runbook](release-5.4-runbook.md). Public API expansion follows evidence, not speculative endpoint names.

## P0 progress — admission and gateway contracts

Source checkpoint: NodeLink 3.10.0 [router admission](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/index.ts), [admission decisions](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/managers/admissionManager.ts), [gateway constants](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/constants.ts), [gateway session](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/server/wsSession.ts), [player events and filters](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts).

| Gateway family | SDK handling / remaining |
| --- | --- |
| ready, playerUpdate, stats | Existing REST/WS session and stats parity; real lab checks |
| TrackStart, TrackEnd, TrackStuck, TrackException, WebSocketClosed | Existing lifecycle; reject unknown end reason from queue/autoplay, raw still observable; audible transitions pending |
| PlayerCreated, PlayerDestroyed, PlayerReconnecting, PlayerConnected, ConnectionStatus, Seek, Pause, VolumeChanged, FiltersChanged | Existing handlers; now project nested filters and validate volume; real filter gateway acceptance added |
| MixStarted, MixEnded | Validate identity, started track/volume and end reason shape before emitting; real layered playback pending |
| EternalBoxInfo, EternalBoxJump, StreamMetadata | Existing raw forwarding; native field typing/authorized provider acceptance remain |
| SponsorBlockSegmentsLoaded, SponsorBlockSegmentSkipped | Existing normalized events; real skipping pending |
| SourceHealthSnapshot, SourceHealthChange | Existing node-scoped health monitor; real provider conditions pending |
| LyricsFound, LyricsLine, LyricsNotFound | Existing raw and normalized readers; provider subscription and seek acceptance pending |
| WorkerFailed, voice receiver, live chat, custom plugin events | Separate extension and recovery contracts; review actual opt-in service schemas |

NodeLink 3.10.0 returns JSON 429 with message, path and Retry-After, but no structured scope. On verified guild routes only, exact official guild rate-limit/quarantine/concurrency messages do not open or extend the entire node circuit; the originating call still fails with its original HttpError and Retry-After, without automatic retry. IP/session/global/unknown messages and other versions retain conservative behavior. A half-open guild rejection releases the probe without declaring recovery. Deterministic HTTP tests are not evidence of real admission load. The release CI now includes a separate restricted, loopback-only NodeLink container with a reduced synthetic guild quota; the bounded probe stops on the first native 429 and requires a different guild to update successfully without opening the node circuit. This is queued evidence, not a passing result.

NodeLink's nested filter state exposes equalizer bands and transition/disabled markers. NyxLink now projects recognized SDK fields, strips transition metadata from replayable state, clears only explicit disabled/null settings, ignores malformed or unknown fields and preserves raw events for callers. No remote data may overwrite the Filters instance's methods or internal ownership. Native gateway event coverage is added to the release CI profile; actual DSP signal and Discord listening remain separate.

## P0 progress — HLS and seek evidence

NodeLink 3.10.0 [HLS handler](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/hls.ts), [session/playlist generator](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/hls/HLSServer.ts), and [fMP4 muxer](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/hls/FMP4Muxer.ts) are the current native wire reference. The SDK verifies fragment type, bounded top-level MP4 box framing, complete response length, and relative manifest URI identity, version, sequence and paired EXTINF duration. Additive optional manifest metadata distinguishes complete VOD from open/unknown-duration manifests; open does not establish real live HLS playback. Session-not-found errors are not feature-unavailable observations. The upstream HLS server can return silence for segments beyond EOF, so use only advertised indices for complete manifests.

The release lab enables HLS only on the disposable official image, uses the locally generated WAV fixture and its exact test-only known duration, and exercises playlist/init/media reads and missing-session isolation. Populated fMP4 payloads establish data transport, not real-world codecs, audible playback, provider access or browser playback. The [official release job](https://github.com/nyxora-labs/NyxLink/actions/runs/52174888670/job/161338424514) at `829569c` passed with open/VOD manifests, init and three populated media fragments, missing-session isolation, and explicit PCM crop frequency transition (440 Hz to 880 Hz). Native HTTP seek still failed; no audible browser or Discord evidence. All triggered non-skipped workflows except Qodana passed. Qodana requires review.

Prior [official release lab](https://github.com/nyxora-labs/NyxLink/actions/runs/52173753220/job/161334721124) verified native guild admission with Retry-After 3000ms, unaffected guild accepted and circuit closed. It also confirmed native HTTP seek at 500ms still fails on NodeLink 3.10.0; explicit client PCM crop and decoded prefix byte ranges passed. See the [seek incident](nodelink-seek-incident.md). No silent fallback, invented duration or claim of server-side seek repair.

## P0 progress — Groups, mixer and native transitions

Pinned NodeLink 3.10.0 contracts: [groups](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.groups.ts), [mix collection](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.id.mix.ts), [mix item](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.id.mix.id.ts), [player PATCH](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.ts), [player runtime](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts).

- Group PATCH is non-atomic; each remaining member must have exactly one state or error. Missing outcomes and duplicate list IDs are rejected. Empty groups and all-error outcomes remain legitimate. Native `track: null` is a no-op; use `track: { encoded: null }` to stop. Group deletion does not destroy players; native groups orchestrate independent pipelines, not shared or sample-synchronized audio. Low-level REST does not synchronize SDK queues or coordinate distributed guild ownership; use only within the application's authorized session.
- Mix POST requires an active, unpaused main track and accepts an encoded track and volume 0–1. Missing layer PATCH/DELETE return 404, successful mutations 204. The native POST builds userData from the decoded track, not the supplied override; the public existing request shape remains compatible but the override is not guaranteed by the native release. No active mixer or automatic migration of layers is claimed by the new test.
- NodeLink top-level `ducking` is now an explicit typed capability; the legacy `track.language` alias follows the audio-track capability. Both reject Lavalink rather than silently sending incompatible payloads. The native crossfade contract has a 0–30000 ms duration, linear/sine/sinusoidal curves, stream/smart/preload modes and bounded buffer parameters. Existing SDK crossfade and queue-aware preloading are preserved.
- AutoMix in 3.10.0 is integrated into native player crossfade analysis scheduling (`AutoMixRegistry`); this source inventory does not establish a standalone released AutoMix control endpoint. Keep separately pinned proposals distinct; audible transitions, analysis quality, successful layered mix create/update/remove, native mix events and cleanup under real voice remain explicit acceptance work.
- The release lab now also exercises group membership add/remove/empty, disabled ducking PATCH and native mixer empty/missing/inactive-state contracts using the generated fixture; The [official integration run at 97c51b1](https://github.com/nyxora-labs/NyxLink/actions/runs/52194012133/job/161400127537) verified group add/remove/empty and crossfade acknowledgement; its mixer block encountered HTTP 429 before the expected missing-layer 404. This revision isolates mixer operations in a fresh synthetic guild after stream tests and retains the normal admission configuration (no rate-limit bypass). [Official release revalidation at 313fca4](https://github.com/nyxora-labs/NyxLink/actions/runs/52202309584/job/161426708013) passed the full protocol integration, including isolated mixer empty/missing/inactive-player contracts and ducking acknowledgement. Active mix and audible transitions remain unverified.

## P0 progress — lyrics, chapters and meaning

Pinned native handlers: [lyrics](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/loadLyrics.ts), [lyrics manager](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/managers/lyricsManager.ts), [chapters](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/loadChapters.ts), [meaning](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/meaning.ts), [lyrics subscription](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.id.lyrics.subscribe.ts).

- Native lyrics GET supports lang/source/type including the captions alias. Validate the response before observing capability; retain lyricsfile, provider metadata, unknown extensions, optional timing and alternate text, and distinguish HTTP success with provider error from empty and lyrics. The legacy return envelope is unchanged; no fabricated lines or timings.
- Native chapter GET returns [] for non-YouTube tracks. Typed reader and legacy envelope remain separate. Typed meaning GET distinguishes empty and meaning; native provider error is HTTP 500, absent meaning service HTTP 503. Fixture tests exercise meaning without contacting external providers.
- Lyrics subscription POST accepts explicit true/false or omission; DELETE unsubscribes. Native repeated subscription is idempotent and does not change skipTrackSource until unsubscribe/re-subscribe. Idle subscription and fixture empty chapters/captions passed in that same official release lab; real timed lyrics events and provider acceptance are not established.
- Qodana's prior failed workflow reported Qodana Cloud license token declined, before scan completion. Do not disable the gate to declare the release green; maintainer must review credentials/license.

## P0 progress — diagnostic contracts and compatibility correction

- The [Node 22/24 validation at 313fca4](https://github.com/nyxora-labs/NyxLink/actions/runs/52202309680) failed the stable declaration guard after widening `LyricsRequestOptions.type`. Preserve its exact 5.3 declaration (`lyrics | onlyCaptions`); JavaScript/wire callers can still use the native captions alias and typed consumers use canonical onlyCaptions. Revalidation pending.
- [Source health handler](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sources.health.ts) and [manager](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/managers/sourceHealthManager.ts) return one synchronous snapshot; validate all summary counters against actual source statuses. Diagnostic HTTP failures no longer enter the playback circuit; retain original bounded HTTP status, body and Retry-After. The WebSocket monitor remains connection-local and is not overwritten by REST.
- [Worker stats contract](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/typings/api/stats.types.ts) includes voiceConnections and frameStats. Add both as optional typed projections, validate numeric fields, preserve signed deficit, exclude unknown fields. A noncluster empty list is legitimate, not proof that active worker metrics have been observed.
- [Connection](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/connection.ts) distinguishes disabled from connection quality. [Metrics](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/metrics.ts) needs explicit config and authorization. The disposable loopback release lab enables metrics with its generated credential and checks text exposition and invalid authorization rejection, plus empty noncluster workers and connection projection. No administrative worker termination or external network probes requested by the client. CI on this revision pending.


## P0 progress — normalized media and recording identity

- [Node 22/24 validation at 45550c4](https://github.com/nyxora-labs/NyxLink/actions/runs/52203551736) passed the stable API guard; [official release lab](https://github.com/nyxora-labs/NyxLink/actions/runs/52203551750/job/161430679332) passed the diagnostic contracts including authenticated Prometheus and rejected invalid authorization. Native 500ms seek still produced a partial WAV / ECONNRESET in the bounded probe. No active cluster worker or real voice claim.
- Pinned NodeLink 3.10.0 providers: [Spotify](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/sources/spotify.ts), [Apple Music](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/sources/applemusic.ts), [Deezer](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/sources/deezer.ts).
- New NyxLink API `track.getMediaMetadata()` unifies released flat metadata, LavaSrc-compatible fields and matching experimental `pluginInfo.media` without mutating raw payloads. Canvas must match the Spotify track URI; Apple editorial HLS scope is omitted unless explicit. Provider media URLs must be HTTPS without credentials; core artwork also permits HTTP. No assets are fetched, no missing URLs invented. Metadata presence does not guarantee playback, availability or authorization.
- Opt-in metadata fallback now considers matching-provider ISRC, skips inconsistent identifiers, rejects explicitly different recording variants when exact ISRC is unavailable, and honors the ytmusic disabled-source alias. Version qualifiers are intentionally conservative heuristics, not a universal recording identification guarantee. Synthetic fixture coverage added; current revision CI and authenticated provider acceptance pending.


## P0 progress — seek and recovery checkpoints

- [Node 22/24 validation at ac024ca](https://github.com/nyxora-labs/NyxLink/actions/runs/52206538996) passed the stable API guard and full test suite (Node 22: 1260 passing, zero failures). [Official backend integration](https://github.com/nyxora-labs/NyxLink/actions/runs/52206539008), Redis, CodeQL and proposal compatibility passed. Qodana still failed; do not remove its gate.
- A confirmed SDK seek or a validated native SeekEvent invalidates pre-seek recovery telemetry, updates the health-check baseline and persists the requested/reported position. The SDK ignores acknowledgements from superseded playback, node sessions or sockets. Recovery prioritizes the current track position (including zero) instead of taking the maximum of old checkpoints, and cannot skip restoration solely because a resumed session had a positive prior position.
- A new non-restoring TrackStart clears stale connection-position telemetry. New tests cover backward seek, zero seek, persistence, stale session acknowledgements and rejected seeks. Full CI on this revision pending. These client-side lifecycle fixes do not repair or certify the native NodeLink HTTP audio stream seek; the pinned native server probe remains a separate acceptance gate.


## P0 progress — mixer lifecycle and backend-aware layer creation

- [Node 22/24 validation at 7c188c9](https://github.com/nyxora-labs/NyxLink/actions/runs/52210304528) passed (Node 22: 1265 passing, zero failures). [Official release integration](https://github.com/nyxora-labs/NyxLink/actions/runs/52210304559), Redis, CodeQL and proposal compatibility passed. Qodana failed; no release gate disabled.
- High-level `Player.addMix(Track)` now uses the same backend-aware TrackResolver as normal playback, including internal metadata tracks and cancellation during resolution. Preserve the original Track, the explicit volume/userData options and the existing raw encoded-string escape hatch. Reject disabled sources for Track input, including the ytmusic alias; raw strings have no source metadata to inspect.
- Mix commands capture registered node identity, session, socket, backend and playback ticket. A superseded successful creation has a best-effort compensating DELETE only if the original live session is still owned; never retry an ambiguous POST, guess an ID or delete in a replacement session. Injected transports must also return valid create/list envelopes.
- Existing opt-in layer recovery restarts finite unexpired layers only after confirmed main migration and source cleanup, with new target IDs; it is not gapless or sample-synchronized restoration. Added synthetic regression cases for cross-backend resolution, cancellation, compensation, disabled-source policy and malformed responses. Full CI for this revision pending; active native mix audio/events still require a real authorized voice acceptance test.


## P0 progress — backend-aware next-track preparation and handoff

- [Node 22/24 validation at f7280c7](https://github.com/nyxora-labs/NyxLink/actions/runs/52216279399) and [official release integration](https://github.com/nyxora-labs/NyxLink/actions/runs/52216279482) passed. Redis, CodeQL and proposal compatibility also passed; Qodana remains failed.
- High-level manual next-track preparation now resolves a Track on the destination backend, rejects disabled source aliases before and after resolution, and aborts pending lookup when superseded. Raw encoded strings remain explicit low-level payloads. Automatic reservation eligibility also honors disabled sources without deleting queue entries.
- Node, session, socket, backend and registered identity fence pending preload PATCH acknowledgements. Stale native TrackStart cannot promote a reservation from a different session/socket/backend, and previously acknowledged reservations from a replaced context are not exposed as current or replayed. Crossfade configuration acknowledgements likewise cannot overwrite remembered intent after session replacement. A superseded acknowledged manual preload attempts to clear only the pending reservation in the original context.
- Confirmed manual and automatic handoffs save the outgoing track to history; only an automatic reservation consumes its exact queue entry. Promoted tracks retain the backend identity for later migration. Added synthetic tests for manual foreign encodings, cancellation, session/socket replacement, disabled aliases, history, and late crossfade config. New CI pending; no claim of audible native AutoMix or real Discord transition timing.


## P0/P1 progress — released source catalog and upstream development audit

- [Node 22/24 validation at 678101c](https://github.com/nyxora-labs/NyxLink/actions/runs/52220377438) passed (Node 22: 1279 passing, zero failures); [official backend integration](https://github.com/nyxora-labs/NyxLink/actions/runs/52220377384), Redis and CodeQL passed. Qodana Cloud declined the license token; no gate disabled.
- Official NodeLink dev [496ae64](https://github.com/PerformanC/NodeLink/tree/496ae64a9013c4e4f5044f5da4a93f47ac5fefd9) compared against [3.10.0 c776933](https://github.com/PerformanC/NodeLink/tree/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10): reviewed loadStream, loadTracks, SponsorBlock and API typings differences. Formatting, type-only imports and CPU documentation changes introduce no new request fields in those reviewed handlers. The development player contains HTTP-range/seek, starvation, and pipeline changes, plus provider-internal fixes; these are not proven by the released-image lab and must not be represented as a fixed native seek. No dev image or provider content fetched.
- The [source catalog](https://github.com/PerformanC/NodeLink/blob/496ae64a9013c4e4f5044f5da4a93f47ac5fefd9/src/managers/sourceManager.ts) is unchanged from the pinned official release. Routing now includes missing terms for Audius, Bilibili, Bluesky, Gaana, Google Drive, iHeartRadio, Letras.mus, NicoVideo, Pandora, plus verified recommendation/lookup/TTS aliases. URL-only providers require URL input, not invented search prefixes. Explicit raw colliding terms remain low-level routing instructions; no single provider identity is claimed for amsearch or mcsearch. Named Mixcloud/Monochrome requires a node advertising only the requested collision participant; named Apple Music rejects an advertised colliding Amazon source. Disabling either participant blocks the ambiguous wire term, intentionally conservative even if a specific backend configuration could disambiguate it.
- Shared disabled-provider policy now also applies to regular Track resolution, metadata fallback, mixer, queue preloads and opt-in mix recovery. Raw encoded strings remain low-level opaque inputs, without invented source metadata. No source or media provider contacted; synthetic catalog/routing tests added. Full CI pending.

### Native audio selection on next-track preparation

NodeLink 3.10.0 accepts `audioTrackId` and legacy `language` on both the primary and next-track update; the server prefers a non-null language alias when both are present. See [released route](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.ts#L1080-L1180). NyxLink validates both fields, accepts explicit null, exposes `setNextTrack(track, userData, audioTrackId)`, and includes selection in the detached pending snapshot. Queue preloading inherits the supported default configured via `setAudioTrackId`; null on a manual preload opts out. This does not introduce a live language-switch endpoint or guarantee provider availability. Existing acknowledged reservations are not retroactively changed by setting a new default. The original stable primary-track declaration remains string-typed (the runtime accepts null, and the legacy language alias is nullable). The old next-track API signature remains available as an overload.

### Audio selection recovery

The current playback attempt retains its own selection separately from the default for future tracks. Explicit play, accepted preload (including an early TrackStart), soft restart and cross-backend migration preserve that intent. On a backend without support, the native field is omitted while the in-memory choice survives; migration rollback restores the previous attempt. This is live-player recovery, not persistence across process termination; provider-specific identifiers may still be unavailable on a different source.

### Persisted active audio selection

The optional `current.audioTrackSelection` field is part of the existing v1 player snapshot and storage record, not a new schema version. An omitted field describes legacy/unknown playback; `{}` records an intentional lack of a selection; `{ id: "…" }` records the selected native identifier. New playback writes the selection after acknowledgement, confirmed crossfade promotion stores the selected next-track intent, and migration uses its existing rollback/persistence boundary. Restoration seeds the playback attempt without creating a synthetic track event. Queue/history, raw provider metadata and future-track defaults are not modified. Import is metadata only; it does not start playback or create voice credentials. Actual recovery still requires the caller/server to restore a player and its voice session; process crashes during an unacknowledged PATCH cannot be treated as proof of server state.

### NodeLink audio telemetry and AutoMix boundary

- Released NodeLink [3.10.0 player serialization](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L4517-L4550) exposes optional `visualization` only when an active, unpaused output has a sample. [The released visualization transform](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/processing/AudioVisualization.ts) measures processed PCM output, not the listener's media position. Its own snapshot expires after one second. The pinned development player serializer also exposes visualization, not the proposed music-analysis or audio-processing fields.
- `Rest.getPlayerTelemetry(guildId)` and `Player.getAudioTelemetry()` use the existing player GET. Return a detached validated projection or `undefined` if a sample is absent; reject incompatible backends and stale node/session/player identities. Only valid observed fields refine capabilities; omission, pause or pipeline inactivity is not endpoint failure. No timer, cache, extra audio pipeline or automatic polling is introduced. Credentials and raw player state are not returned.
- `musicAnalysis` and `audioProcessing` are separately validated optional proposal-compatible fields, not promised on released servers. AutoMix outro analysis is internal to native next-track preparation ([released player code](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L5100-L5165)); there is no standalone released per-player AutoMix API in this inventory. NyxLink already exposes crossfade mode and next-track preparation, not an invented AutoMix endpoint. Audible transitions and analysis quality still require real backend/voice acceptance tests.

```ts
const sample = await player.getAudioTelemetry();
if (sample?.visualization) {
    // Render only the available output-clock sample.
    const levels = sample.visualization.rms;
}
```

### Native stream event parity (NodeLink 3.10.0)

The released [gateway constants](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/constants.ts) include StreamMetadataEvent, EternalBoxInfoEvent and EternalBoxJumpEvent. [The player emitter](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L1560-L1594) carries the radio payload as `stream`, not `metadata`, and beat navigation as `eternalbox`. [The ICY decoder](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/icyMetadata.ts) defines nullable station headers, raw/parsed metadata, fields and receivedAt. [The EternalBox source](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/sources/eternalbox.ts#L1490-L1506) sends loop/jump beat indices; these are not timestamps or queue indices.

NyxLink adds `readNodeLinkStreamEvent` and the typed `nodeLinkStreamEvent` manager observation while preserving the original raw streamMetadata, eternalBoxInfo and eternalBoxJump events. The projection validates native field names, bounds untrusted strings/ICY maps, preserves nulls and beat indices, omits full provider/user data, and is detached. Explicit links are untrusted values, never fetched. Events without a usable track encoding remain available through legacy raw events only. Observations are fenced to current node/session/socket/backend, player ownership and track attempt, including same-encoding replacements when wire markers are present; no synthetic starts, queue moves or seeks are generated. Real radio/EternalBox server playback remains acceptance work.

The pinned [Lavalink 4.3.0 WebSocket contract](https://github.com/lavalink-devs/Lavalink/blob/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/docs/api/websocket.md) lists the five core event names (TrackStart, TrackEnd, TrackException, TrackStuck and WebSocketClosed), already dispatched in NyxLink. This event-name audit is not proof of every payload or live plugin behavior; those remain separately tested.

### Failure gateway validation and recovery fencing

The pinned [Lavalink 4.3.0 WebSocket contract](https://github.com/lavalink-devs/Lavalink/blob/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/docs/api/websocket.md#trackexceptionevent) defines the three exception severities, nullable message, cause/stack fields, integer stuck threshold and typed voice close envelope. The [NodeLink 3.10.0 player emitter](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L733-L747) can emit a null track during voice failure; other native stuck events add a reason. NyxLink validates action-driving fields, preserves nullable/optional legacy fields, and does not apply explicitly null or stale track errors to a current track. Raw node observations remain available. Unknown severity and malformed envelopes cannot trigger recovery. Legacy omitted-track events are still accepted for backward compatibility where no identity is available; this is not equivalent to exact wire attempt correlation.

Recovery fences include node/session/socket/backend identity, current registration, player ownership and playback generation. Stuck and exception observations cannot alter the validated severity policy, seek/restart a replaced track, or emit a late queueEnd for a new command. Voice close destruction and delayed ordinary reconnects additionally recheck channel and pre-recovery voice identity. A fresh close can replace a stale queued timer rather than being lost behind it; the special NodeLink close path retains its existing fenced recovery. Async recovery failure is contained at the gateway dispatch boundary. Tests are synthetic and do not certify live Discord reconnection or native audio behavior.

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

- Opt-in same-backend discretionary rebalance on confirmed overload: idle/paused players only; shared recovery slots, fresh destination headroom and source/player cooldown. Active playback migrations remain pending further validation.

- Automatic rebalance outcome event, process-local aggregate counters, OpenTelemetry span/duration and private Prometheus/JSON diagnostics; failure versus cancellation classified independently of emergency failover.

- Guarded active Lavalink-to-Lavalink rebalance is separately opt-in; requires fresh advancing playback evidence and conservative finite-track bounds. NodeLink active playback and cross-backend discretionary transfers remain pending native-state validation.

- Simple released NodeLink-to-NodeLink active rebalance has an independent opt-in and bounded read-only native-state preflight. Complex mixer/transition playback, unobservable external mutations and cross-backend discretionary migrations remain out of scope.

- Opt-in exact current-track resolution for manual transfers across confirmed backends: one destination URI lookup, exact provider identity and finite seekable duration/position checks, no metadata fallback. This is a prerequisite for discretionary cross-backend rebalance; automatic cross-backend policy and native-state parity are still pending.

- Independently opt-in, idle/paused cross-backend discretionary maintenance for the verified 4.3.0/3.10.0 pair, with empty queue/history, portable local controls, bounded source-state reads and exact current-track resolution. Same-backend destinations remain preferred; command/session/voice changes abort before ownership mutation. Active cross-backend and complex audio/queue portability are not enabled.

- Optional bounded queue/history portability for idle/paused cross-backend maintenance: at most eight combined entries, shared eight-second strict lookup deadline, prevalidated target encodings, transactional list installation and reference-based rollback. Large queues, mixed encoding provenance, live playback and advanced native audio remain outside this policy.

- Optional static equalizer/channel-mix configuration portability across the released pair, with explicit capabilities, local/remote normalized-state comparison, intent fencing and one bounded destination confirmation before source cleanup. Other common and backend-exclusive filters are classified but remain excluded from automatic cross-backend maintenance pending DSP/runtime validation.

- Broaden verified filter configuration portability to bounded karaoke/distortion with shared defaults, and separately opt-in explicit tremolo, vibrato and rotation for paused/idle maintenance. Missing modulation parameters, differing rate/low-pass semantics and native/plugin effects remain excluded. The destination reinitializes DSP/modulation state; this is not audio equivalence.

### Queue preload migration lifecycle

The queue-aware scheduler now exposes detached `getQueuePreloadState()` status and preserves the live preference when migration suspends it. Confirmed unsupported backends incur no idle preload commands. Committed migrations reset scheduler backoff and invalidate stale queued work/failure callbacks; manual reservations remain nonportable. Disabling during an in-flight acknowledgment coalesces a cleanup. Automatic migration eligibility and process-restart persistence are unchanged.

### Durable queue preload preference

`IPlayerConfig.queuePreload`, `getQueuePreloadOptions()` and schema-1 snapshots retain only the validated enabled flag and a canonical 1000–120000 ms lead window (default 35000). Direct configuration on a known unsupported backend still rejects enabling, but restoring a stored preference there is safe and dormant. Import/export never stores native reservations, credentials, scheduler jobs or crossfade acknowledgements. At that stage crossfade itself was not yet durable; the subsequent crossfade lifecycle section supersedes that limitation. Existing storage revision and guild ownership fences apply; setter writes are asynchronous like other synchronous player preferences.

### Durable crossfade and adopted-session acknowledgement fence

Schema-1 stored player metadata now retains normalized crossfade intent. No native acknowledgment or next-track reservation survives process termination. The existing configuration status remains backward compatible; `getCrossfadeApplicationStatus()` reports local write acknowledgment only in the matching node, session, socket and adapter. Both explicit high-level and raw player crossfade updates store acknowledged intent. A failed or ambiguous native write invalidates application evidence without changing the remembered preference. The [released player serialization](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L4517-L4553) contains crossfade but not nextTrack; restored NodeLink players therefore require an explicit acknowledged next-track clear before automatic preparation, rather than treating missing data as an empty reservation. Normal play/restart/migration can reapply crossfade; no automatic write is triggered solely by adopted-session metadata. Full remote readback reconciliation remains separate.

### Durable native audio preferences

Schema-1 snapshots, player storage and restored configuration now retain bounded released-contract fading sections (including tape, scratch, pause/resume and nested ducking), the independent top-level ducking boolean, loudness normalization, and default future-track audio selection. The [released NodeLink fading sanitizer](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.ts#L936-L1019) replaces the configuration rather than merging missing sections; NyxLink persists only recognized request fields, not runtime state. Explicit raw and high-level writes share session-fenced acknowledgement; ambiguous writes invalidate only the affected control's evidence. Restored preferences remain dormant on incompatible backends and are projected on subsequent supported playback/restart. Default audio ID removal does not erase the active track's own selection. Discretionary NodeLink maintenance now requires current-session disabled acknowledgement for all native effects rather than accepting restored false flags as evidence. No native reservations, effect measurements, provider audio guarantees or credentials are persisted.

### Native audio readback reconciliation

The released NodeLink 3.10.0 [fading and crossfade sanitizers](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.players.ts#L936-L1053) and [player serialization](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L4517-L4553) now drive an explicit, bounded, read-only `inspectNativeAudioState()` diagnostic. Complete native fading, crossfade and normalization can match or diverge; incomplete/malformed fields remain unknown. Top-level ducking and native next-track remain unobservable. No read is issued on Lavalink or releases without a verified readback contract. Current command and preference changes fence the report, and the return contains only statuses, never raw server data or voice credentials. Remote reconciliation is diagnostic only, not automatic writes or evidence of an audible effect. The prior native preference integration test now explicitly simulates a fresh Discord voice handshake after asserting credentials were not restored from metadata.

### Unified common playback and shared-filter readback

`inspectPlaybackState()` makes one bounded GET for the pinned released Lavalink 4.3.0 or NodeLink 3.10.0 contracts and reports common playback, shared-filter and native-control statuses together. Compare serialized track identity, player volume, paused flag, voice connection/channel when available and only a stable paused seekable position. Do not infer drift from advancing playback. The [Lavalink 4.3.0 filter serialization](https://github.com/lavalink-devs/Lavalink/blob/4.3.0/LavalinkServer/src/main/java/lavalink/server/player/filters/FilterChain.kt#L116-L145) and [protocol defaults](https://github.com/lavalink-devs/Lavalink/blob/4.3.0/protocol/src/commonMain/kotlin/dev/arbjerg/lavalink/protocol/v4/filters.kt) differ from the [NodeLink 3.10.0 filter state](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L3543-L3733), which can retain transition and disabled markers and spreads scalar filter values into objects. Compare only verified, conservative shared configuration ranges; unknown extensions, native/plugin fields or ambiguous scalar/transition state never certify a match. No raw payload or credentials leave the method, and no automatic correction or cross-backend portability guarantee follows from a match.

### Explicit playback settings repair

`await player.repairPlaybackState({ volume: true, paused: true, filters: true, loudnessNormalizer: true })` opts into repairing selected, observed differences against the current local intent. No fields default to enabled. The pinned released contracts are Lavalink 4.3.0 and NodeLink 3.10.0. A single serialized operation performs at most GET → PATCH → GET, each with a two-second transport budget. The PATCH is restricted to common player volume and pause, fully verified shared filters on Lavalink, and observable NodeLink loudness normalization. Unknown, unsupported, suspended or unsafe fields are not written. NodeLink filter replacement is deliberately excluded because patch/transition semantics do not prove a complete safe replacement. A mismatched track or known mismatched voice channel blocks writes; pause repair requires an active or paused local track. No seek, track replacement, voice change, preload modification, automatic correction, 404 recovery or retry is performed. A potentially dispatched write without verified readback is indeterminate. The report contains sanitized statuses, not credentials or raw state. Local command/ownership/session fences do not provide an atomic compare-and-swap against external server writers, and confirmed readback is not proof of audible DSP equivalence.

NodeLink 3.10.0 additionally accepts `fading: true` in the repair selection. Its [released setter](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L3439-L3447) replaces the verified fading configuration without changing next-track state. The [crossfade setter](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/playback/player.ts#L5423-L5438), by contrast, can clear or reschedule an existing reservation, so crossfade is deliberately not a repair option. Use the existing explicit crossfade API for that behavior. Top-level ducking and nextTrack are not observable in the released readback. Fading includes the nested ducking preference when configured, not the independent toggle. Current-session fading acknowledgement is invalidated on dispatch and re-established only after a confirmed readback.

### Released stream HEAD inspection and method-level audit

The pinned [NodeLink 3.10.0 loadStream handler](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/loadStream.ts#L1488-L1712) distinguishes POST/GET audio, HEAD decoded metadata and OPTIONS/CORS. `Rest.getNodeLinkDecodedStreamInfo(encodedTrack, { format: 'wav', range: 'bytes=0-43' })` sends exactly one HEAD, with no client audio stream, redirect or retry. It selects only decoded raw/PCM or WAV, validates 200/206, range consistency and safe integer lengths, returns detached selected metadata, and fences the backend/socket/session. Finite byte lengths are calculated from encoded track metadata, not a guarantee of actual decoder output. The encoded track is necessarily placed in the query; use trusted nodes and redact query strings in proxy/server logs. HEAD with passthrough/formats is deliberately excluded because the upstream handler can resolve external providers. POST remains the canonical existing audio and format-discovery transport; GET is an equivalent query alias. OAuth remains POST-only in NyxLink to avoid query-string refresh tokens. OPTIONS belongs to HTTP CORS negotiation; HLS aliases do not introduce independent operations. HLS HEAD metadata is not yet exposed. Raw profiler file, socket/inspector and UI remain intentionally excluded. Official local release integration adds two metadata-only HEAD range assertions against a generated fixture; passing status awaits CI.
