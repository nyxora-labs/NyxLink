# December 2026 released-backend refresh

NyxLink 5.4 development is not a released candidate. This refresh keeps the historical 4.2.2 and NodeLink baseline/modern profiles intact while adding a separate `release` profile.

| Backend | Release and immutable source | Official image manifest evidence |
| --- | --- | --- |
| Lavalink | [4.3.0](https://github.com/lavalink-devs/Lavalink/releases/tag/4.3.0), `cb2b3b4ad3a302f2c0f511d5ec04788657e2d133` | [Ubuntu image job](https://github.com/lavalink-devs/Lavalink/actions/runs/48903759880/job/150405591993), digest `sha256:8fa81eeb4d7599536a4dfc2a4f1faab1b963280f63ae8c96805bc48672a85a8d` |
| NodeLink | [3.10.0](https://github.com/PerformanC/NodeLink/releases/tag/v3.10.0), `c7769333e72a57d287de7fe7c3e7a9b98cd7ab10` | [Official image job](https://github.com/PerformanC/NodeLink/actions/runs/49433187607/job/152163276823), digest `sha256:f06901939a2408d07f94eb7450f7ddb2225875969dd37e2d4e71ce21b4976174` |

The release profile validates server versions and image revision labels; image digests were taken from upstream's successful manifest-push logs. Run on an isolated Linux Docker host:

```sh
pnpm run build
NYXLINK_CONTAINER_ENGINE=docker NYXLINK_NODELINK_PROFILE=release node scripts/test-backends.cjs
NYXLINK_CONTAINER_ENGINE=docker NYXLINK_NODELINK_PROFILE=release node scripts/test-nodelink-modern.cjs
```

The backend protocol workflow now schedules both of those checks separately from the older profiles. The proposal workflow also checks released NodeLink's committed JavaScript modules for advanced lyrics (including TTML), audio visualization and collection normalization, using only synthetic input. The experimental fork and older merged-module jobs remain historical comparisons, not proof of release compatibility.

## Client-side changes

NodeLink 3.10.0's [source catalog](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/managers/sourceManager.ts) declares Chzzk `chsearch`/`chzzksearch`, Zing MP3 `zmsearch`/`zingsearch`, and QQ Music `qqsearch`. Canonical names and aliases now route to the proper NodeLink source, respect disabled-provider configuration, and reject explicit Lavalink selection instead of sending unsupported prefixes. This does not assert that a provider is enabled or can play every track.

## Remaining work

- Confirm CI on the exact new revision; the updated released images have not yet been run in this workspace.
- Audit NodeLink 3.10 admission/429 semantics, streaming and HLS, seek, audio preference and event contracts against the official release and later dev fixes.
- Check Lavalink 4.3.0 plugin compatibility (especially the existing XM native incident), voice endpoints with paths, session resumption and timeout handling.
- Retain 5.3 public API compatibility, package/Redis/soak gates and actual Discord listening acceptance. No version bump, Git tag, registry publication or stable branch modification is part of this refresh.

## API parity tranche 1

- [Lavalink 4.3.0 session handler](https://github.com/lavalink-devs/Lavalink/blob/cb2b3b4ad3a302f2c0f511d5ec04788657e2d133/LavalinkServer/src/main/java/lavalink/server/io/SessionRestHandler.kt) rejects a supplied timeout of zero. The client omits the timeout when explicitly disabling resumption with zero; the acknowledgement retains the server's timeout. Positive fractional seconds round up for detected Lavalink 4.3+ to avoid shortening the configured window. Enabled zero is rejected locally. [NodeLink 3.10 session handler](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/sessions.id.ts) accepts zero and fractional seconds; historical/unknown adapters retain their wire payload.
- [NodeLink 3.10 loadStream](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/loadStream.ts) permits HTTP byte ranges for decoded raw PCM and WAV as well as passthrough; finite representations support 206, full open-ended requests may return 200 and live/unknown-length streams may ignore a Range. The SDK validates one safe integer range, forwards native position and Range (the server gives valid Range precedence), and disallows combining Range with client-side PCM trimming. It explicitly requests decoded raw for the default format to prevent accidental passthrough on download-only nodes. This does not establish native position seeking or audible playback.
- Deterministic HTTP fixtures and a release-only real backend check for session patches, WAV header ranges and raw PCM ranges are added. Their CI results on this change must be observed before assigning passing status.
- See [the API parity and innovation roadmap](api-parity-roadmap.md) for scope, dependencies and acceptance gates. No public declarations, release tags or package versions are changed in this tranche.

## API parity tranche 2

NodeLink's [CPU/frame wire types](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/typings/utils.types.ts) use `nodelinkLoad`; its [REST stats endpoint](https://github.com/PerformanC/NodeLink/blob/c7769333e72a57d287de7fe7c3e7a9b98cd7ab10/src/api/stats.ts) adds detailed counters. Retain the legacy public `lavalinkLoad` as a compatibility alias for a finite NodeLink load when the server did not supply it. Preserve the native value, frames and counters. Add optional typed native fields to `INodeStats`; REST and WS apply the same non-mutating projection. No fabricated measurements, no change to Lavalink payloads. A release-only stats lab assertion and local regression fixture are included. CI on this change remains required.


## Stabilization evidence and remaining acceptance

At `9b4ea6dab25c2961de090093c217a5338757528a`, the [released backend job](https://github.com/nyxora-labs/NyxLink/actions/runs/52581869632/job/162700577822) passed all 26 protocol tests, including both cross-backend rollback directions with real destination volume drift, no Discord voice. The [Node 22 validation](https://github.com/nyxora-labs/NyxLink/actions/runs/52581869618/job/162700578156) passed 1,516 tests. The new independent release-profile short and extended endurance lanes require fresh verification; previously passing endurance used the historical profile. The dedicated 24–72 h soak additionally requires exact release image/version evidence. See [the release gates](release-5.4-runbook.md). No audible migration, long-duration released soak, provider playback, or release approval is inferred.


## Expanded Lavalink plugin release audit — 2026-12-29

The official latest-release metadata still reports Lavalink 4.3.0 and NodeLink 3.10.0. The eleven upstream plugin repositories return the same latest release tags as the previously pinned lab. No plugin JAR pin is changed merely on a version lookup.

| Plugin | Latest upstream tag (same as pin) | Metadata comparison |
| --- | --- | --- |
| YouTube | [1.18.2](https://github.com/lavalink-devs/youtube-source/releases/tag/1.18.2) | YouTube plugin JAR digest matches |
| LavaSrc | [4.8.3](https://github.com/topi314/LavaSrc/releases/tag/4.8.3) | Plugin JAR digest matches |
| DuncteBot | [1.7.2](https://github.com/DuncteBot/skybot-lavalink-plugin/releases/tag/1.7.2) | Plugin JAR digest matches |
| XM | [0.2.8](https://github.com/esmBot/lava-xm-plugin/releases/tag/v0.2.8) | JAR digest matches; native incident remains open |
| Java Timed Lyrics (both variants) | [1.6.6](https://github.com/DuncteBot/java-timed-lyrics/releases/tag/1.6.6) | Both JAR digests match |
| LavaSearch | [1.0.0](https://github.com/topi314/LavaSearch/releases/tag/1.0.0) | Release asset size matches; no upstream digest metadata |
| lyrics.kt | [2.6.1](https://github.com/DRSchlaubi/lyrics.kt/releases/tag/2.6.1) | Release asset size matches; no upstream digest metadata |
| Google TTS | [1.0.1](https://github.com/DuncteBot/tts-plugin/releases/tag/1.0.1) | Release asset size matches; no upstream digest metadata |
| LavaDSPX | [0.0.5](https://github.com/devoxin/LavaDSPX-Plugin/releases/tag/0.0.5) | Tag matches; JitPack pin retained |
| LavaLyrics | [1.1.0](https://github.com/topi314/LavaLyrics/releases/tag/1.1.0) | Tag matches; existing Maven pin retained |
| SponsorBlock | [3.0.1](https://github.com/topi314/SponsorBlock-Plugin/releases/tag/3.0.1) | Tag matches; existing Maven pin retained |

This is a release metadata review, not a fresh download or provider acceptance. The lab independently verifies the actual JAR bytes against the existing SHA-256 pins on every execution. Missing upstream digests are not replaced with invented hashes.

The expanded matrix now runs twelve profiles against both immutable Lavalink 4.2.2 and 4.3.0 images (24 isolated jobs); the primary LavaLyrics/SponsorBlock pair is also tested against both. The helper validates the server's actual reported version, and on the released image its pinned source-revision label, before checking exact advertised plugin names/versions and executing acceptance checks. The expected server identity and plugin hashes are recorded even on a failed job; observed server identity is included only after verification. The baseline artifact/report names are preserved, with distinct release report paths. Downloads of missing images use the bounded helper; server execution and assertions are not retried. Pull requests changing the matrix/lab/pins trigger the expanded workflow on GitHub-hosted runners with read-only repository permissions. No failures are suppressed. Provider credentials, Discord voice, and audible playback remain outside this matrix.

XM HTTP MOD, local MOD and HTTP XM are independent probes for each runtime. A direct server failure or crash prevents claiming SDK compatibility; the existing 4.2.2 incident is not assumed to reproduce on 4.3.0, nor is it considered fixed before the new jobs complete. See [XM incident](xm-native-compatibility.md).


### Observed plugin matrix results and separate evidence receipts

At `79f841bb08e182bd7a55ac95eef36f79e622f443`, the [expanded matrix](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312) completed 12/12 released-runtime jobs and 9/12 historical-runtime jobs. The historical failures were exactly HTTP MOD, local MOD and HTTP XM with LIBXMP native exit 139; all three pinned 4.3.0 counterparts passed direct REST and SDK recognition and retained a running server. The [primary LavaLyrics/SponsorBlock release job](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522243/job/162744301884) passed its five checks; the baseline primary job also passed. [Node 22 and 24 validation](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522201) passed, with 1,526/1,526 tests on Node 22. Historical XM remains a real failure, not a client-level problem solved by suppressing errors.

The new independent verification job downloads the same-run artifacts and requires all twelve exact-source reports of the selected profile; it checks the pinned runtime identity, JAR hashes, plugin versions, required protocol observations and tracker server status. A missing, failed, stale or mismatched report prevents certification. Both verification jobs remain visible, and the historical workflow outcome is not made green. Reports generated before this change lack the clean source-revision field and cannot certify the new receipt. A successful receipt does not certify external providers, audio output, live Discord, or a release. The new verifier requires fresh CI.
