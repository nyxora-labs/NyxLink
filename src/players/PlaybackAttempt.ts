import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Node } from '../entities/Node';
import type { Player } from '../entities/Player';
import { playbackGuard } from './PlaybackGuard';

const markerKey = '__nyxlinkPlaybackAttempt';
type TrackData = { encoded?: string; userData?: Record<string, any>; audioTrackId?: string | null; language?: string | null };
/** An object also represents an intentional absence, distinct from unknown legacy playback. */
export type AudioSelection = { id?: string };
const selectionOf = (track: TrackData): AudioSelection => ({ id: track.language ?? track.audioTrackId ?? undefined });
type Marker = { version: 1; id: string; hadValue: boolean; value?: unknown };
type Attempt = { id: string; encoded: string; node: Node; session: string; socket: Node['socket']; backend: Node['backend']; ticket: number; started: boolean; ended: boolean; waitForStart: boolean; wire: boolean; restoring?: boolean; audioSelection?: AudioSelection };

function marker(track: TrackData): Marker | undefined {
    const value = track.userData?.[markerKey];
    return value && value.version === 1 && typeof value.id === 'string' && typeof value.hadValue === 'boolean' ? value : undefined;
}

function cleanPlaybackTrack<T extends TrackData>(track: T): T {
    const identity = marker(track);
    if (!identity) return track;
    const data = { ...track.userData };
    if (identity.hadValue) data[markerKey] = identity.value;
    else delete data[markerKey];
    return { ...track, userData: data };
}

/** Tracks wire attempts independently of encodings and user command generations. */
export class PlaybackAttempt {
    private current?: Attempt;
    private preloaded?: Attempt;
    private restoredSelection?: { encoded: string; selection: AudioSelection };

    constructor(private readonly player: Player) {}

    /** Seed state without inventing a wire attempt or accepting a stale TrackStart. */
    public restoreAudioSelection(encoded: string, selection: AudioSelection): void {
        this.restoredSelection = { encoded, selection: { ...selection } };
    }

    private create(node: Node, encoded: string): Attempt {
        return {
            id: randomUUID(), encoded, node, session: node.sessionId, socket: node.socket, backend: node.backend,
            ticket: playbackGuard(this.player).ticket,
            started: false, ended: false, wire: true,
            waitForStart: this.current?.ended === true && this.current.encoded === encoded,
        };
    }

    private decorate<T extends TrackData>(track: T, attempt: Attempt): T {
        const data = track.userData ?? {};
        const identity: Marker = { version: 1, id: attempt.id, hadValue: Object.hasOwn(data, markerKey) };
        if (identity.hadValue) identity.value = data[markerKey];
        return { ...track, userData: { ...data, [markerKey]: identity } };
    }

    public begin<T extends TrackData>(node: Node, track: T, restoring = false, selection = selectionOf(track)) {
        const previous = this.current;
        const previousPreload = this.preloaded;
        const previousSelection = this.restoredSelection;
        this.restoredSelection = undefined;
        const attempt = this.create(node, track.encoded!);
        attempt.restoring = restoring;
        attempt.audioSelection = { ...selection };
        this.current = attempt;
        return {
            track: this.decorate(track, attempt),
            accepted: (response: any) => {
                const echoed = response?.track;
                const identity = echoed && marker(echoed);
                return echoed === undefined || (echoed !== null && echoed.encoded === attempt.encoded && (!identity || identity.id === attempt.id));
            },
            rollback: () => {
                if (this.current === attempt && !attempt.started) {
                    this.current = previous;
                    this.restoredSelection = previousSelection;
                    if (playbackGuard(this.player).isCurrent(attempt.ticket)) {
                        if (previous) previous.ticket = attempt.ticket;
                        if (previousPreload && this.preloaded === previousPreload && previousPreload.node === this.player.node) previousPreload.ticket = attempt.ticket;
                    }
                }
            },
        };
    }

    private matchesPreloadContext(attempt: Attempt, node: Node): boolean {
        return attempt.node === node && attempt.session === node.sessionId &&
            attempt.socket === node.socket && attempt.backend === node.backend;
    }

    public preload<T extends TrackData>(node: Node, track: T | null) {
        const previous = this.preloaded;
        const ticket = playbackGuard(this.player).ticket;
        const attempt = track ? this.create(node, track.encoded!) : undefined;
        if (attempt && track) attempt.audioSelection = selectionOf(track);
        this.preloaded = attempt;
        return {
            track: track ? this.decorate(track, attempt!) : null,
            // A TrackStart may promote this attempt before PATCH returns.
            pending: () => !!attempt && this.preloaded === attempt && !attempt.started && this.matchesPreloadContext(attempt, node),
            rollback: () => {
                if (this.preloaded === attempt) {
                    this.preloaded = previous && this.matchesPreloadContext(previous, this.player.node) ? previous : undefined;
                    if (this.preloaded && playbackGuard(this.player).isCurrent(ticket)) this.preloaded.ticket = ticket;
                }
            },
        };
    }

    private active(node: Node, track: TrackData): Attempt | undefined {
        if (this.player.destroyed || this.player.node !== node || !track.encoded) return undefined;
        const ticket = playbackGuard(this.player).ticket;
        if (!this.current) {
            if (this.player.current?.encoded !== track.encoded) return undefined;
            this.current = this.create(node, track.encoded);
            if (this.restoredSelection?.encoded === track.encoded) this.current.audioSelection = { ...this.restoredSelection.selection };
            this.restoredSelection = undefined;
            const identity = marker(track);
            const data = this.player.current.userData ?? {};
            this.current.wire = !!identity && identity.hadValue === Object.hasOwn(data, markerKey) &&
                (!identity.hadValue || isDeepStrictEqual(identity.value, data[markerKey]));
            if (this.current.wire) this.current.id = identity!.id;
        }
        const attempt = this.current;
        const identity = attempt.wire ? marker(track) : undefined;
        if (attempt.node !== node || attempt.ticket !== ticket || attempt.encoded !== track.encoded || identity && identity.id !== attempt.id) return undefined;
        return attempt;
    }

    public start(node: Node, track: TrackData): 'current' | 'preloaded' | false {
        const pending = this.preloaded;
        const identity = marker(track);
        if (pending && this.matchesPreloadContext(pending, node) && pending.ticket === playbackGuard(this.player).ticket &&
            this.player.node === node && !this.player.destroyed && pending.encoded === track.encoded &&
            (identity ? identity.id === pending.id : this.player.current?.encoded !== track.encoded)) {
            this.current = pending;
            this.restoredSelection = undefined;
            this.preloaded = undefined;
            pending.started = true;
            return 'preloaded';
        }
        const attempt = this.active(node, track);
        if (!attempt || attempt.ended || attempt.started) return false;
        attempt.started = true;
        return 'current';
    }

    public end(node: Node, track: TrackData): boolean {
        const attempt = this.active(node, track);
        if (!attempt || attempt.ended || (!attempt.wire || !marker(track)) && attempt.waitForStart && !attempt.started) return false;
        attempt.ended = true;
        return true;
    }

    public accepts(node: Node, track: TrackData): boolean {
        const attempt = this.active(node, track);
        return !!attempt && !attempt.ended;
    }

    /** Passive event correlation: never create, promote or end a playback attempt. */
    public matchesObservation(node: Node, track: TrackData): boolean {
        if (this.player.destroyed || this.player.node !== node || !track.encoded || this.player.current?.encoded !== track.encoded) return false;
        const attempt = this.current;
        if (!attempt) return true;
        const identity = attempt.wire ? marker(track) : undefined;
        return !attempt.ended && attempt.node === node && attempt.ticket === playbackGuard(this.player).ticket &&
            attempt.encoded === track.encoded && (!identity || identity.id === attempt.id);
    }

    /** The choice belongs to the current playback attempt, not the next-play default. */
    public audioSelection(encoded: string): AudioSelection | undefined {
        const attempt = this.current;
        if (attempt?.encoded === encoded && attempt.audioSelection) return { ...attempt.audioSelection };
        return !attempt && this.restoredSelection?.encoded === encoded ? { ...this.restoredSelection.selection } : undefined;
    }

    /** Restoration starts retain local pause/seek intent, including later confirmed controls. */
    public isRestoring(): boolean {
        return this.current?.restoring === true;
    }

    public retain(ticket: number): void {
        if (this.player.destroyed || !playbackGuard(this.player).isCurrent(ticket)) return;
        if (this.current?.node === this.player.node) this.current.ticket = ticket;
        if (this.preloaded && this.matchesPreloadContext(this.preloaded, this.player.node)) this.preloaded.ticket = ticket;
    }

    /** A rejected migration may have received a start before its HTTP acknowledgement failed. */
    public checkpoint(): (ticket: number) => void {
        const current = this.current ? { ...this.current } : undefined;
        const preloaded = this.preloaded ? { ...this.preloaded } : undefined;
        const restoredSelection = this.restoredSelection;
        return ticket => {
            this.current = current ? { ...current } : undefined;
            this.preloaded = preloaded ? { ...preloaded } : undefined;
            this.restoredSelection = restoredSelection;
            this.retain(ticket);
        };
    }

    /** Public tracks retain caller metadata; transport identities never enter snapshots. */
    public clean<T extends TrackData>(track: T): T {
        return this.current?.wire ? cleanPlaybackTrack(track) : track;
    }
}

const attempts = new WeakMap<Player, PlaybackAttempt>();
export function playbackAttempt(player: Player): PlaybackAttempt {
    let attempt = attempts.get(player);
    if (!attempt) { attempt = new PlaybackAttempt(player); attempts.set(player, attempt); }
    return attempt;
}
