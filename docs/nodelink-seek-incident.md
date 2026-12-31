# Open compatibility defect: NodeLink WAV HTTP seeking aborts

**Status:** unresolved, reproducible against an immutable NodeLink modern image.  
**First observed:** 2026-11-22  
**Related PR:** [#26](https://github.com/SebasLoadJs/NyxLink/pull/26)

## Environment

- Server: NodeLink `3.10.0-dev.2026-11-15.8`
- Source commit: `97bbce1e169f18811c69836e3d0fa7f87e1d13fe`
- Docker image: `ghcr.io/performanc/nodelink@sha256:922acc221c5f3239a795ba616e925c01b86f9f41a3ac3bc5c1b2b91859fcc64e`
- Input: generated 440 Hz mono S16LE 48 kHz RIFF/WAV served by the local HTTP fixture over loopback, with HTTP Range supported
- Audio output: NodeLink `POST /v4/loadstream`, requested as 48 kHz stereo PCM in WAV
- Discord bot, voice or gateway: **not involved**

## Reproduction

1. Run the isolated NodeLink lab with `NYXLINK_CONTAINER_ENGINE=docker` and `NYXLINK_NODELINK_PROFILE=modern`.
2. Load `http://127.0.0.1:<fixture-port>/seek-tone.wav` (3-second fixture) using `GET /v4/loadtracks`.
3. Call `node.rest.loadStream({ encodedTrack, format:'wav', volume:100, position:0 })`. It returns decoded audio.
4. Call `node.rest.loadStream({ encodedTrack, format:'wav', volume:100, position:500 })` and drain the returned stream.
5. The seeked stream fails with `ECONNRESET: aborted`. The earlier one-second fixture also failed with `aborted`.

Evidence:
- [1-second fixture CI failure](https://github.com/SebasLoadJs/NyxLink/actions/runs/45054168769)
- [3-second fixture CI failure](https://github.com/SebasLoadJs/NyxLink/actions/runs/45054676413/job/137307154021)

The decoded track's advertised duration was also insufficiently reliable for the first 3-second test assertion. That assertion was replaced with a real PCM length measurement; the subsequent position-500 stream still aborted.

## Proven separately

- WAV format returns actual 48 kHz stereo S16LE audio with nonzero samples.
- Raw PCM format returns actual nonzero samples.
- Volume 0 suppresses the PCM signal.
- Volume 25 attenuates RMS amplitude relative to volume 100.

Those passing observations do **not** certify seek, source-independent playback, Crossfade, AutoMix, Opus/Discord UDP or gap-free node failover.

## Investigation needed

[Inferencia] HTTP range seeking, decoder EOF/length finalization, or a mismatch between the announced HTTP Content-Length and actual PCM bytes might trigger the abort. The responsible implementation layer is **not proven**. Inspect the server pipeline and HTTP connection framing; reproduce with raw PCM and other source formats before attributing this to NodeLink or NyxLink.

The normal modern backend acceptance job records `seekEvidence.status: 'failed'` as a diagnostic instead of falsely listing seek as a passing feature. To make seeking a required gate for a targeted investigation, set `NYXLINK_REQUIRE_SEEK=1`. Do not treat a green baseline job as a successful seek test.

*GitHub Issues are disabled in SebasLoadJs/NyxLink (the API returned HTTP 410), so this repository document is the persistent tracker.*


## HTTP-framing differential probe

The isolated modern-NodeLink test lab additionally sends four independent,
bounded requests against the same three-second synthetic encoded track:

| Probe | Output format | JSON position | HTTP Range |
| --- | --- | ---: | --- |
| wav-position | WAV | 500 ms | none |
| raw-position | raw PCM | 500 ms | none |
| wav-range | WAV | 0 ms | bytes=96044- |
| raw-range | raw PCM | 0 ms | bytes=96000- |

All offsets use the advertised 48 kHz, 16-bit, two-channel PCM layout:
192 bytes per millisecond and 44 bytes of RIFF header. The probe records
HTTP status, Content-Length, Content-Range, transfer encoding, bytes
received, whether Node.js marked the response complete and any error code.
It does **not** store the encoded track, Authorization header, audio bytes
or local credentials. HTTP completion of a range response alone is not
proof of correct audio seek contents, which requires separately examining
decoded PCM.

Real results are included under `seekWireProbes` in the pinned NodeLink
lab report; hypotheses about transport behavior must be updated only
after observing those results.


### Initial HTTP framing result and duration hypothesis

The first differential run showed:
- WAV with JSON `position:500`: HTTP 200, chunked transfer, 44-byte
  RIFF header then abort; `complete:false`.
- Raw PCM with JSON `position:500`: `ECONNRESET` before HTTP headers.
- Both HTTP `Range` variants: HTTP 200, complete **full-track** output
  (576044 bytes WAV, 576000 bytes raw), **not** HTTP 206 and **not**
  the requested trim. No Content-Length was announced in either case.
- Thus a mismatch between advertised Content-Length and received bytes
  is **not supported by this evidence**; the server used chunked transfer.

[Inferencia] The pinned NodeLink HTTP source constructs decoded tracks
with `length:-1`. Its streaming route treats non-positive duration as
live/unknown-length and ignores HTTP ranges for that condition. A
separate test-only `seekMetadataProbe` now re-encodes the same HTTP
track with its duration measured from actual decoded PCM (3 seconds),
then tries a byte range and nonzero JSON position. This is an isolated
diagnostic **only**: forged duration metadata must not be applied to
ordinary music streams without reliable duration evidence.


### Controlled re-encoding result (known 3,000 ms)

The candidate NodeLink `dev` head is still the pinned
`97bbce1e169f18811c69836e3d0fa7f87e1d13fe`; there is no
newer `dev` revision to test from this remote at the time of the probe.

The modern test re-encoded **only the generated 3-second HTTP track**
with its known duration from decoded audio; no production track metadata
was changed. The pinned backend reported:

- Original HTTP track: `length=-1`, `isStream=false`.
- Test-only track: `length=3000`, `isStream=false`.
- `format=raw`, `Range: bytes=96000-` on known-duration track:
  request ended in `ECONNRESET` **before headers**.
- `format=wav`, `position=500` on known-duration track:
  HTTP 200 advertised `Content-Length: 480044`, wrote only
  44 RIFF/WAV header bytes, then aborted (`complete=false`).

The positive track length makes the route calculate finite output sizes,
but it **does not repair the decoder or stream completion**. For the
original unknown-length HTTP track, responses used chunked framing and
ignored HTTP Range. The statement that this defect is *solely* caused
by missing duration metadata is therefore disproven by this experiment.

**Unresolved:** inspect the server's `seekableStream` integration for
WAV and its handling of source range/seek requests. Do not automatically
re-encode ordinary user tracks with fabricated durations or retry broken
remote seeks as successful playback. The NyxLink client must continue
reporting these streams as failed.


## Opt-in NyxLink workaround: client-side raw PCM crop

When the server cannot seek, callers who explicitly opt in can request
NyxLink's `seekMode: 'pcm-trim'` on `Rest.loadStream()`, or pass it as
the fifth argument options to `Node.loadDirectStream()`:

```ts
const { stream, headers } = await node.rest.loadStream(
  { encodedTrack, format: 'raw', volume: 100, position: 500 },
  { seekMode: 'pcm-trim' }
);
```

This is a **client-side PCM crop, not a server-side seek**. NyxLink sends
`position:0, format:'raw'` to NodeLink, streams the real decoded
48 kHz/stereo/S16LE bytes, discards exactly `192 * positionMs` initial
bytes with backpressure, then exposes the remaining raw PCM stream.
A sample boundary is respected by requiring integer milliseconds.

Safety and compatibility:
- **Explicit opt-in only**: the standard `seekMode:'server'` behavior
  and all existing applications are unchanged.
- **Raw PCM only**, including the historical `format:'pcm'` alias.
  WAV output is rejected rather than returning an incorrect RIFF header.
- Offsets must be integers between 0 and **30,000 ms**; a longer offset
  fails before issuing any network request.
- Remote decode/stream errors, cancellation and EOF before the offset
  remain errors. Missing audio is never replaced by synthetic silence.
- Cropping uses stream backpressure (bounded buffer) but requires NodeLink
  to decode and transmit everything before the requested offset. It
  consumes extra CPU, bandwidth and latency and is inappropriate for
  large seeks or ordinary long-form music seeking.
- The returned headers exclude remote length, range and transfer framing
  that no longer describes the cropped PCM.
- A real isolated NodeLink CI result is required before claiming this
  workaround succeeds, and **it does not resolve** the NodeLink HTTP
  `position:500`/`Range` decoder error described above.

For production use, prioritize fixing the server's seeking behavior
and verifying the audio route under a real Discord voice connection.

## Official NodeLink 3.10.0 reproducibility — 2026-12-27

The [release integration job](https://github.com/nyxora-labs/NyxLink/actions/runs/52173753220/job/161334721124) on `c211a4b0` observed the same failure against the published official image. The synthetic 3-second HTTP WAV returned length -1. Native WAV position 500ms returned only 44 header bytes then aborted; native raw position reset before headers. Both HTTP Range requests against unknown-duration metadata returned complete full-track 200 responses, not sought audio. Test-only known-duration encoding still returned ECONNRESET for nonzero raw byte range and a 44-byte truncated WAV response with declared Content-Length 480044.

The same job passed the explicit NyxLink client-side 500ms PCM crop, non-silent tail, and known-duration *prefix* WAV-header/raw PCM ranges with 206. Prefix ranges do not exercise nonzero native seek. Official dev `496ae64a9013c4e4f5044f5da4a93f47ac5fefd9` is 36 commits ahead of the release; its compare shows formatting-only changes in loadStream and streamProcessor in those files, not evidence of a repair. Do not assert native seek is fixed by updating to dev. Production fix requires an independently verified upstream patch and frequency/byte assertions.


## Official dev differential investigation — 2026-12-29

The [official dev comparison](https://github.com/PerformanC/NodeLink/compare/496ae64a9013c4e4f5044f5da4a93f47ac5fefd9...7b02e9b0780ea32a6de8b1c081866a9a39387ad4) has six more commits, including upstream HTTP URL renewal and seekable request changes. The official release remains v3.10.0. These changes do not establish a WAV seek repair by inspection. The independent `NodeLink dev native seek investigation` workflow checks out the exact official revision `7b02e9b0780ea32a6de8b1c081866a9a39387ad4`, builds the upstream Dockerfile on an ephemeral hosted runner, verifies image revision and reported version, observes raw/WAV position and range wire outcomes, then requires actual PCM length and the 440→880 Hz fixture transition plus finite-duration HTTP framing. No fallback or synthetic silence is accepted. The result is separate from official released-image acceptance and intentionally fails if native seek cannot be proven. The upstream Dockerfile resolves its own dependencies at build time; the source SHA is pinned, not a reproducible release image digest. No provider credentials, Discord voice, production node or npm publication is involved. The Deezer-specific fork patch is a different playback defect and does not certify this HTTP WAV route. Await actual workflow evidence before claiming any repair.


## Official dev result and isolated candidate — 2026-12-30

The [official dev strict job](https://github.com/nyxora-labs/NyxLink/actions/runs/52663772439/job/162978256197) built and started the pinned source successfully. It reproduced all six wire observations: raw nonzero position reset before headers; WAV returned 44 header bytes then aborted; both unknown-duration ranges returned the complete full-track representation; known-duration WAV announced 480044 bytes but sent only 44; known-duration raw range reset before headers. The strict audio test stopped at raw-position-audio. No native seek was certified. The [seekable-stream source](https://github.com/1Lucas1apk/seekable-stream/blob/master/src/index.js) detects WAV but the inspected generic time-to-byte range branch does not rebuild a RIFF header for a nonzero start. This is a source-level hypothesis consistent with the observed decoder failure, not proof of the precise installed dependency revision or native failure trace.

The experimental [NodeLink fork revision `71a7853ae02f9bee06cf6dc03e8576b2b54262cf`](https://github.com/SebasLoadJs/NodeLink/commit/71a7853ae02f9bee06cf6dc03e8576b2b54262cf) preserves the WAV container at source offset zero and discards complete 48 kHz stereo s16le decoded frames before effects. The bounded candidate rejects offsets beyond 30 seconds, unsupported nonzero seek with a positive end position, unexpected decoded PCM format and premature EOF; it is **not** an efficient arbitrary-duration WAV byte-range seek. Zero-position and non-WAV paths are intended to remain unchanged. Four pure unit checks passed locally; generated dist files are not synchronized in the fork yet, so build from source. The dual strict workflow separately builds the official and candidate source pins and compares their native API results. Candidate acceptance is pending GitHub Actions; no fork code is installed or enabled by the NyxLink SDK, no official upstream PR/merge or production release is implied. The independent official failure remains visible.


## Successful isolated candidate — 2026-12-30

The [strict candidate job](https://github.com/nyxora-labs/NyxLink/actions/runs/52812823758/job/163478672865) passed against fork source `71a7853ae02f9bee06cf6dc03e8576b2b54262cf` and SDK `dc101ffb01f315f94c04ca0fe998ec12959fb9da`. A 500 ms native raw seek removed exactly 96000 bytes and changed measured frequency from 440 to 880 Hz. WAV output was 480044 bytes with 880 Hz PCM, and known-duration raw range returned complete HTTP 206 (480000 bytes). The [official dev comparison](https://github.com/nyxora-labs/NyxLink/actions/runs/52812823758/job/163478673394) still failed. Unknown-duration Range requests returned the full 200 representation even on the successful candidate; no range support is claimed there. These are isolated generated-fixture results, not Discord audio or production approval. The new candidate-only extended gate covers fractional/edge positions, extensionless WAV, finite unaligned ranges, EOF and the 30-second bound, and cancellation of a throttled local origin with subsequent recovery. It is intentionally strict and requires new CI observations. No general arbitrary-duration seek or upstream inclusion is claimed.
