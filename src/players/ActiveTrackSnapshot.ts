import type { Player } from '../entities/Player';
import { TrackCodec, type TrackSnapshot } from '../tracks/TrackCodec';
import { playbackAttempt, type AudioSelection } from './PlaybackAttempt';

/** Absence of the record means legacy/unknown; an empty object means no override. */
export function readStoredAudioSelection(value: unknown): AudioSelection | undefined {
    if (value === undefined) return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid stored audio track selection');
    const id = Object.hasOwn(value, 'id') ? (value as Record<string, unknown>).id : undefined;
    if (id !== undefined && typeof id !== 'string') throw new TypeError('Invalid stored audio track selection');
    return id === undefined ? {} : { id };
}

/** Selection is playback state, never provider metadata, queue or history state. */
export function serializeActiveTrack(player: Player): TrackSnapshot | null {
    const track = player.current;
    if (!track) return null;
    const selection = playbackAttempt(player).audioSelection(track.encoded);
    const snapshot = TrackCodec.serialize(track);
    if (selection) snapshot.audioTrackSelection = selection.id === undefined ? {} : { id: selection.id };
    return snapshot;
}
