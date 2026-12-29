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
