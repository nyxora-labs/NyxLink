import { createHash } from 'node:crypto';
import { addAbortSignal, Readable } from 'node:stream';
import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import type { Track } from '../entities/Track';
import { analyzePcm, compareAcousticProfiles, MAX_ACOUSTIC_SAMPLE_MS } from './AcousticProfile';
import type { AcousticProfile } from './AcousticProfile';
import { isDisabledSource } from '../tracks/SourcePolicy';

export interface AcousticRecommendationOptions {
    /** Native NodeLink PCM by default, or an application-authorized PCM source. */
    source?: 'nodelink' | 'custom';
    /** Traditional recommendations (default), or end the queue without autoplay. */
    fallback?: 'traditional' | 'none';
    loadPcm?: (track: Readonly<{ encoded: string; identifier: string; source: string }>,
        context: Readonly<{ guildId: string; nodeId: string; signal: AbortSignal; maxDurationMs: number }>) => Readable | undefined | Promise<Readable | undefined>;
    sampleMs?: number;
    maxCandidates?: number;
    timeoutMs?: number;
    cacheEntries?: number;
    cacheTtlMs?: number;
}

interface Settings { sampleMs: number; maxCandidates: number; timeoutMs: number; cacheEntries: number; cacheTtlMs: number }
interface State {
    options: AcousticRecommendationOptions;
    loader: AcousticRecommendationOptions['loadPcm'];
    settings: string;
    inFlight: number;
    cache: Map<string, { expires: number; profile: AcousticProfile }>;
}
const states = new WeakMap<object, State>();
const DEFAULT_ACOUSTIC_OPTIONS: AcousticRecommendationOptions = Object.freeze({ source: 'nodelink', fallback: 'traditional' });

function parse(options: AcousticRecommendationOptions): Settings {
    const bounded = (value: number | undefined, fallback: number, min: number, max: number) => {
        const n = value ?? fallback;
        if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError('Invalid acoustic recommendation limit');
        return n;
    };
    if (!options || !['nodelink', 'custom'].includes(options.source ?? 'nodelink') ||
        !['traditional', 'none'].includes(options.fallback ?? 'traditional') ||
        (options.source === 'custom' && typeof options.loadPcm !== 'function')) throw new TypeError('Invalid acoustic recommendation source');
    return {
        sampleMs: bounded(options.sampleMs, 6000, 1000, MAX_ACOUSTIC_SAMPLE_MS),
        maxCandidates: bounded(options.maxCandidates, 3, 2, 6),
        timeoutMs: bounded(options.timeoutMs, 7500, 100, 15000),
        cacheEntries: bounded(options.cacheEntries, 128, 0, 256),
        cacheTtlMs: bounded(options.cacheTtlMs, 300000, 1000, 3600000)
    };
}

async function sample(stream: Readable, sampleMs: number, signal: AbortSignal): Promise<AcousticProfile | undefined> {
    const bytes = Buffer.allocUnsafe(sampleMs * 192);
    let used = 0;
    try {
        signal.throwIfAborted();
        addAbortSignal(signal, stream);
        for await (const chunk of stream) {
            signal.throwIfAborted();
            if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) throw new TypeError('PCM stream must contain bytes');
            const count = Math.min(bytes.length - used, chunk.byteLength);
            bytes.set(chunk.subarray(0, count), used);
            used += count;
            if (used === bytes.length) break;
        }
        signal.throwIfAborted();
        return analyzePcm(bytes.subarray(0, used));
    } finally { if (!stream.destroyed) stream.destroy(); }
}

/** Adaptive ranking, constrained to the metadata-preferred candidates; no playback side effects. */
export async function acousticRecommendations(node: Node, player: Player, seed: Track, candidates: Track[],
    options: AcousticRecommendationOptions | undefined, parent: AbortSignal, active: () => boolean): Promise<Track[]> {
    const config = options ?? DEFAULT_ACOUSTIC_OPTIONS;
    const fallback = config.fallback === 'none' ? [] : candidates;
    if (candidates.length < 2 || parent.aborted || !active()) return fallback;
    let settings: Settings;
    try { settings = parse(config); } catch { return fallback; }
    const source = config.source ?? 'nodelink', loader = config.loadPcm;
    if (source === 'nodelink' && !node.isNodeLink) return fallback;
    let state = states.get(player.manager);
    const fingerprint = JSON.stringify({ ...settings, source, fallback: config.fallback ?? 'traditional' });
    if (!state) {
        state = { options: config, loader, settings: fingerprint, inFlight: 0, cache: new Map() };
        states.set(player.manager, state);
    }
    if (state.options !== config || state.loader !== loader || state.settings !== fingerprint) {
        state.options = config; state.loader = loader; state.settings = fingerprint; state.cache.clear();
    }
    if (state.inFlight >= 2) return fallback;
    const current = state;
    current.inFlight++;
    const controller = new AbortController();
    const signal = AbortSignal.any([parent, controller.signal]);
    const timer = setTimeout(() => controller.abort(new Error('Acoustic recommendation budget exhausted')), settings.timeoutMs);
    const session = node.sessionId, socket = node.socket, backend = node.backend;
    const valid = () => !signal.aborted && active() && player.node === node && !node.destroyed && !player.manager.destroyed &&
        node.sessionId === session && node.socket === socket && node.backend === backend &&
        current.options === config && current.loader === loader && current.settings === fingerprint;
    const get = async (track: Track): Promise<AcousticProfile | undefined> => {
        if (!valid()) return undefined;
        const info = track.getInfo();
        if (info.isStream || !track.encoded || !info.identifier ||
            isDisabledSource(info.sourceName, player.manager.options.sources?.disabledSources)) return undefined;
        const key = createHash('sha256').update(JSON.stringify([player.guildId, node.identifier, track.encoded])).digest('hex');
        const old = current.cache.get(key);
        if (old) {
            current.cache.delete(key);
            if (old.expires > Date.now()) { current.cache.set(key, old); return old.profile; }
        }
        let stream: Readable | undefined;
        try {
            if (source === 'custom') {
                stream = await loader!(Object.freeze({ encoded: track.encoded, identifier: info.identifier, source: info.sourceName }),
                    Object.freeze({ guildId: player.guildId, nodeId: node.identifier, signal, maxDurationMs: settings.sampleMs }));
            } else {
                const response = await node.rest.loadStream({ encodedTrack: track.encoded, format: 'raw', position: 0 }, { signal, timeoutMs: settings.timeoutMs });
                if (response.stream instanceof Readable) stream = response.stream;
            }
            if (!(stream instanceof Readable)) return undefined;
            if (!valid()) { stream.destroy(); return undefined; }
            const profile = await sample(stream, settings.sampleMs, signal);
            if (!profile || !valid()) return undefined;
            if (settings.cacheEntries > 0) {
                current.cache.set(key, { expires: Date.now() + settings.cacheTtlMs, profile });
                while (current.cache.size > settings.cacheEntries) {
                    const first = current.cache.keys().next().value;
                    if (first === undefined) break;
                    current.cache.delete(first);
                }
            }
            return profile;
        } catch { if (stream instanceof Readable && !stream.destroyed) stream.destroy(); return undefined; }
    };
    const ranking = async (): Promise<Track[]> => {
        const previous = await get(seed);
        if (!previous || !valid()) return fallback;
        const scores: Array<{ track: Track; score: number }> = [];
        for (const candidate of candidates.slice(0, settings.maxCandidates)) {
            if (!valid()) return fallback;
            const profile = await get(candidate);
            if (profile) scores.push({ track: candidate, score: compareAcousticProfiles(previous, profile) });
        }
        if (scores.length < 2 || !valid()) return fallback;
        const best = Math.max(...scores.map(entry => entry.score));
        return scores.filter(entry => Math.abs(entry.score - best) <= 0.015).map(entry => entry.track);
    };
    // Return on cancellation even if an application callback ignores AbortSignal.
    // Its slot is retained until that callback actually settles, bounding stuck work.
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<Track[]>(resolve => {
        onAbort = () => resolve(fallback);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
    });
    const work = ranking().catch(() => fallback).finally(() => { current.inFlight--; });
    try { return await Promise.race([work, aborted]); }
    finally { clearTimeout(timer); if (onAbort) signal.removeEventListener('abort', onAbort); }
}
