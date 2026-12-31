/** Detached control/lifecycle observations from the released NodeLink 3.10.0 gateway.
 * No voice payload, session credentials, track metadata or arbitrary server fields.
 */
export type NodeLinkControlObservation =
    | { kind: 'volume'; guildId: string; volume: number }
    | { kind: 'seek'; guildId: string; positionMs: number; deltaMs: number }
    | { kind: 'pause'; guildId: string; paused: boolean }
    | { kind: 'created'; guildId: string; volume: number; paused: boolean; connected: boolean }
    | { kind: 'destroyed' | 'reconnecting' | 'connected'; guildId: string };

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const volume = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1000;

/** These wire names are native state mutations, not Lavalink's five core events.
 * Do not inhibit raw or registered plugin observations, or shared lyrics events.
 */
export const nodeLinkStateEventTypes = new Set<string>([
    'ConnectionStatusEvent', 'VolumeChangedEvent', 'FiltersChangedEvent', 'SeekEvent', 'PauseEvent',
    'PlayerDestroyedEvent', 'PlayerReconnectingEvent', 'PlayerConnectedEvent'
]);

export function readNodeLinkControlEvent(value: unknown): NodeLinkControlObservation | undefined {
    if (!record(value) || value.op !== 'event' || typeof value.guildId !== 'string' || !/^\d{17,20}$/.test(value.guildId)) return;
    const guildId = value.guildId;
    switch (value.type) {
        case 'VolumeChangedEvent':
            if (volume(value.volume)) return { kind: 'volume', guildId, volume: value.volume };
            break;
        case 'SeekEvent':
            // Released NodeLink reports position - startPosition, not an absolute duration.
            if (finite(value.position) && value.position >= 0 && finite(value.duration)) return { kind: 'seek', guildId, positionMs: value.position, deltaMs: value.duration };
            break;
        case 'PauseEvent':
            if (typeof value.paused === 'boolean') return { kind: 'pause', guildId, paused: value.paused };
            break;
        case 'PlayerCreatedEvent':
            if (record(value.player) && value.player.guildId === guildId && volume(value.player.volume) &&
                typeof value.player.paused === 'boolean' && record(value.player.state) && typeof value.player.state.connected === 'boolean') {
                return { kind: 'created', guildId, volume: value.player.volume, paused: value.player.paused, connected: value.player.state.connected };
            }
            break;
        case 'PlayerDestroyedEvent':
            return { kind: 'destroyed', guildId };
        case 'PlayerReconnectingEvent':
        case 'PlayerConnectedEvent':
            // The official event includes a cloned native voice object, which may contain secrets.
            // Its contents are not needed to observe this lifecycle transition.
            if (record(value.voice)) return { kind: value.type === 'PlayerConnectedEvent' ? 'connected' : 'reconnecting', guildId };
            break;
    }
}
