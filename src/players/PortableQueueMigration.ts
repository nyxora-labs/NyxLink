import type { Player } from '../entities/Player';
import type { Node } from '../entities/Node';
import type { Track } from '../entities/Track';
import { TrackCodec } from '../tracks/TrackCodec';
import { TrackResolver, TrackResolutionError } from '../tracks/TrackResolver';
import { isDisabledSource } from '../tracks/SourcePolicy';

/** Bound maintenance work, not the application's normal queue size. */
export const portableQueueLimit = 8;

export function isPortableRecording(track: Track, source: Node, target: Node): boolean {
    const info = track.getInfo();
    return (!track.backend || track.backend === source.backend?.kind) && track.pluginInfo?.needsStream !== true &&
        typeof info.uri === 'string' && /^https?:\/\//i.test(info.uri) && !!info.identifier && !!info.sourceName &&
        source.backend?.supports('source:' + info.sourceName.toLowerCase()) === true &&
        target.backend?.supports('source:' + info.sourceName.toLowerCase()) === true &&
        !isDisabledSource(info.sourceName, target.manager.options.sources?.disabledSources) &&
        info.isStream === false && info.isSeekable === true && Number.isFinite(info.length) && info.length > 0 &&
        Number.isFinite(info.position) && info.position >= 0 && info.position <= info.length;
}

export function portableListsEligible(player: Player, source: Node, target: Node): boolean {
    const count = player.queue.size + player.previous.length;
    if (!count) return true;
    if (player.manager.options.node?.autoRebalanceCrossBackendQueue !== true || count > portableQueueLimit) return false;
    return [...player.queue.tracks, ...player.previous].every(track => isPortableRecording(track, source, target));
}

const signature = (track: Track): string => JSON.stringify([TrackCodec.serialize(track), track.retries]);
const same = (actual: readonly Track[], expected: readonly Track[]): boolean =>
    actual.length === expected.length && expected.every((track, index) => actual[index] === track);

/** Detached list membership and metadata evidence, including order and duplicate
 * occurrences. Refuse unrepresentable snapshots rather than migrating them. */
export function capturePortableLists(player: Player) {
    const queue = [...player.queue.tracks], history = [...player.previous];
    const originals = [...new Set([...queue, ...history])];
    const signatures = originals.map(signature);
    const matches = (): boolean => {
        try {
            return same(player.queue.tracks, queue) && same(player.previous, history) &&
                originals.every((track, index) => signature(track) === signatures[index]);
        } catch { return false; }
    };
    return { queue, history, originals, matches };
}

export type PortableLists = ReturnType<typeof capturePortableLists>;

/** Prepare all encodings before touching the remote player or its stored owner.
 * A queue/back operation plays at zero; a finished history entry can therefore
 * be resolved from a zero-position copy without altering its original record. */
export async function preparePortableLists(player: Player, snapshot: PortableLists, source: Node, target: Node,
    signal: AbortSignal, valid: () => boolean) {
    const replacements = new Map<Track, Track>();
    for (const original of snapshot.originals) {
        signal.throwIfAborted();
        if (!valid() || !snapshot.matches()) throw new TrackResolutionError('Portable queue changed during resolution');
        if (!isPortableRecording(original, source, target)) throw new TrackResolutionError('Queue recording is not portable');
        const copy = TrackCodec.restore(TrackCodec.serialize(original));
        copy.position = 0;
        const resolved = await TrackResolver.resolve(copy, target, source, signal, true);
        if (!valid() || !snapshot.matches()) throw new TrackResolutionError('Portable queue changed during resolution');
        resolved.position = Math.min(original.getInfo().position, resolved.getInfo().length);
        resolved.retries = original.retries;
        replacements.set(original, resolved);
    }
    const queue = snapshot.queue.map(track => replacements.get(track)!);
    const history = snapshot.history.map(track => replacements.get(track)!);
    const reverse = new Map<Track, Track>([...replacements].map(([original, resolved]) => [resolved, original] as const));
    let installed = false;
    return {
        install(): boolean {
            if (!snapshot.matches()) return false;
            if (replacements.size) {
                player.queue.tracks = queue.slice();
                player.previous = history.slice();
                installed = true;
            }
            return true;
        },
        matchesInstalled(): boolean {
            return same(player.queue.tracks, queue) && same(player.previous, history);
        },
        rollback(): void {
            if (!installed) return;
            // Never resurrect removed entries or discard additions/reordering
            // made by the consumer while destination persistence was pending.
            player.queue.tracks = player.queue.tracks.map(track => reverse.get(track) ?? track);
            player.previous = player.previous.map(track => reverse.get(track) ?? track);
            installed = false;
        },
    };
}
