# XM 0.2.8 — native compatibility incident

**Status: incompatible on pinned Lavalink 4.2.2; all three tested tracker-recognition cases passed on pinned Lavalink 4.3.0.** Historical upstream incident remains open for the old runtime. No general claim about all JVM, architecture, source files or audible playback.

## Observed evidence

- NyxLink revision `432935b2920560aad684edd10e34046b8de64f58`, [matrix run 45948900581](https://github.com/SebasLoadJs/NyxLink/actions/runs/45948900581).
- Lavalink 4.2.2, exact image digest in `tests/integration/backend-servers.json`.
- Upstream [XM v0.2.8](https://github.com/esmBot/lava-xm-plugin/releases/tag/v0.2.8), exact SHA-256 `05999770b3f7aecdd9264daa164c5402875e9cfbf8ae66e30f74b4d4abe21af2`.
- Plugin advertises its version, backend connects, and original WAV fixture loads successfully.
- Three independent Linux containers each fail on their first direct tracker REST request: HTTP MOD, mounted local MOD, HTTP XM. JVM fatal-frame classification is LIBXMP, exit 139, OOM false. SDK follow-up deliberately not run because the server exited.
- No third-party music or provider credentials are involved.

## Reproduce in a disposable Linux lab

From the pinned NyxLink checkout, install the lockfile and build. Run these separately, never on production:

```sh
pnpm install --frozen-lockfile
pnpm run build
node scripts/test-lavalink-plugin-matrix.cjs xm-mod-http
node scripts/test-lavalink-plugin-matrix.cjs xm-mod-local
node scripts/test-lavalink-plugin-matrix.cjs xm-native
```

Reports are written under `.runtime/plugin-matrix/`. The lab uses generated original fixtures, verified JARs, a random temporary password and read-only plugin/config mounts. Raw JVM fatal logs are not published.

## Candidate cause, not yet proven

The [pinned probe](https://github.com/esmBot/lava-xm-plugin/blob/v0.2.8/src/main/java/net/esmbot/lavaxm/LavaXmContainerProbe.java) instantiates the native Player, sets sample-skip flags, calls loadModuleFromMemory, then obtains Module and FrameInfo without starting playback. The precise native call that crashes has not been identified. A source-level change must be validated against the Java binding and native library in the same isolated lab; no untested patch is presented as a fix. The upstream release endpoint still reported v0.2.8 on 2026-11-29 (release published 2025-07-06); no replacement release has been verified. The regular pinned Lavalink plugin integration job passed on 2026-11-29, but it is not the expanded XM matrix and does not clear this native incident.

## Operator guidance

Do not install this tested XM build on the affected Lavalink 4.2.2 runtime in production. Its probe is a server-side extension, so restricting explicit .xm/.mod requests in a client does not establish safety for all other media requests. The pinned Lavalink 4.3.0 combination is the preferred candidate for further XM acceptance; voice/playback and broader native stability still require validation. The historical strict XM jobs remain failing. A separate upstream issue or patched build is not submitted or distributed by this document.


## Released-runtime comparison — 2026-12-29

The upstream latest release still reports v0.2.8 with the exact previously pinned JAR digest. The expanded lab now supports the official digest-pinned Lavalink 4.3.0 runtime in addition to the historical 4.2.2 image:

```sh
node scripts/test-lavalink-plugin-matrix.cjs xm-mod-http release
node scripts/test-lavalink-plugin-matrix.cjs xm-mod-local release
node scripts/test-lavalink-plugin-matrix.cjs xm-native release
```

Each command creates a separate disposable container. The release report is separate from the baseline report and confirms runtime identity before acceptance. A crash stays a failure; no SDK workaround or upstream fix is asserted. The [expanded matrix at source revision `79f841bb08e182bd7a55ac95eef36f79e622f443`](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312) completed:

| Generated fixture | Lavalink 4.2.2 | Lavalink 4.3.0 |
| --- | --- | --- |
| HTTP MOD | [LIBXMP, exit 139; SDK not run](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312/job/162744303499) | [Native REST TRACK, SDK TRACK, server running](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312/job/162744303361) |
| Local MOD | [LIBXMP, exit 139; SDK not run](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312/job/162744303683) | [Native REST TRACK, SDK TRACK, server running](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312/job/162744303446) |
| HTTP XM | [LIBXMP, exit 139; SDK not run](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312/job/162744303448) | [Native REST TRACK, SDK TRACK, server running](https://github.com/nyxora-labs/NyxLink/actions/runs/52594522312/job/162744303555) |

All six jobs used the exact same XM JAR digest. The released runtime matched its pinned server version and source revision. The historical crashes had OOM=false and occurred in the initial direct REST probe, before SDK load. On 4.3.0 all six REST/SDK recognition observations returned TRACK; all three containers remained running. This demonstrates an observed runtime-dependent difference, not the precise native root cause, general stability, audio decoding/playback, or an SDK workaround. No upstream patch was submitted, and no failure was suppressed. The new independent evidence verifier will keep released and historical outcomes separate after fresh runs.
