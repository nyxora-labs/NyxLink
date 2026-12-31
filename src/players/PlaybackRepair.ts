import type { Node } from '../entities/Node';
import { isDeepStrictEqual } from 'node:util';
import { normalizeNodeLinkFading } from '../backends/NodeLinkFading';
import type { IFilters, NodeLinkFadingOptions } from '../typings/Interfaces';
import type { capturePlaybackReadback, PlaybackStateReconciliation } from './PlaybackStateReconciliation';

export interface PlaybackRepairOptions {
    volume?: boolean;
    paused?: boolean;
    filters?: boolean;
    loudnessNormalizer?: boolean;
    fading?: boolean;
}
export type PlaybackRepairField = 'volume' | 'paused' | 'filters' | 'loudnessNormalizer' | 'fading';
export type PlaybackRepairFieldStatus = 'not-requested' | 'matched' | 'unsupported' | 'unsafe' | 'unknown' | 'confirmed' | 'not-confirmed' | 'cancelled';
export interface PlaybackRepairReport {
    status: 'no-op' | 'blocked' | 'busy' | 'unavailable' | 'unverified' | 'cancelled' | 'confirmed' | 'partial' | 'indeterminate';
    fields: Record<PlaybackRepairField, PlaybackRepairFieldStatus>;
    before?: PlaybackStateReconciliation;
    after?: PlaybackStateReconciliation;
}
/** A restricted internal patch; no track, voice, seek or reservation mutation. */
export type PlaybackRepairPatch = { volume?: number; paused?: boolean; filters?: IFilters; loudnessNormalizer?: boolean; fading?: NodeLinkFadingOptions };

const fields: PlaybackRepairField[] = ['volume', 'paused', 'filters', 'loudnessNormalizer', 'fading'];
const allowedFilters = new Set(['volume','equalizer','karaoke','timescale','tremolo','vibrato','rotation','distortion','channelMix','lowPass','pluginFilters']);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export function normalizePlaybackRepairOptions(options: unknown): PlaybackRepairOptions {
    if (!record(options) || Object.keys(options).some(key => !fields.includes(key as PlaybackRepairField)) ||
        fields.some(key => options[key] !== undefined && typeof options[key] !== 'boolean')) throw new TypeError('Invalid playback repair options');
    return Object.fromEntries(fields.filter(key => options[key] === true).map(key => [key, true])) as PlaybackRepairOptions;
}

export function repairFields(options: PlaybackRepairOptions, selected: PlaybackRepairFieldStatus = 'unknown'): PlaybackRepairReport['fields'] {
    return Object.fromEntries(fields.map(key => [key, options[key] === true ? selected : 'not-requested'])) as PlaybackRepairReport['fields'];
}

export function repairPatchFields(patch: PlaybackRepairPatch): PlaybackRepairField[] {
    return fields.filter(key => Object.hasOwn(patch, key));
}

/** Validate restricted public transport input separately from the high-level plan. */
export function validatePlaybackRepairPatch(node: Pick<Node, 'backend' | 'isNodeLink'>, patch: unknown): asserts patch is PlaybackRepairPatch {
    if (!record(patch) || Object.keys(patch).length === 0 || Object.keys(patch).some(key => !fields.includes(key as PlaybackRepairField))) throw new TypeError('Invalid playback repair patch');
    const lava = node.backend?.kind === 'lavalink' && node.backend.version === '4.3.0' && !node.isNodeLink;
    const nl = node.backend?.kind === 'nodelink' && node.backend.version === '3.10.0' && node.isNodeLink;
    if (!lava && !nl) throw new TypeError('Unverified playback repair backend');
    if (Object.hasOwn(patch, 'volume') && (typeof patch.volume !== 'number' || !Number.isFinite(patch.volume) || patch.volume < 0 || patch.volume > 1000 || lava && !Number.isInteger(patch.volume))) throw new TypeError('Invalid repair volume');
    if (Object.hasOwn(patch, 'paused') && typeof patch.paused !== 'boolean') throw new TypeError('Invalid repair pause state');
    if (Object.hasOwn(patch, 'loudnessNormalizer') && (!nl || typeof patch.loudnessNormalizer !== 'boolean' || node.backend?.featureStatus('loudnessNormalizer') === 'unavailable')) throw new TypeError('Unsupported repair loudness normalization');
    if (Object.hasOwn(patch, 'fading') && (!nl || node.backend?.featureStatus('fading') === 'unavailable' ||
        !isDeepStrictEqual(normalizeNodeLinkFading(patch.fading), patch.fading))) throw new TypeError('Unsupported or noncanonical repair fading');
    const filters = patch.filters;
    if (Object.hasOwn(patch, 'filters') && (!lava || !record(filters) ||
        Object.keys(filters).some(key => !allowedFilters.has(key) ||
            key === 'pluginFilters' && (!record(filters.pluginFilters) || Object.keys(filters.pluginFilters).length !== 0)))) {
        throw new TypeError('Unsupported repair filter configuration');
    }
}

/** Write only explicitly selected, observable differences. Filter replacement is
 * restricted to released Lavalink and its fully understood configuration. */
export function planPlaybackRepair(node: Pick<Node, 'backend' | 'isNodeLink'>, local: ReturnType<typeof capturePlaybackReadback>,
    before: PlaybackStateReconciliation, options: PlaybackRepairOptions): { patch: PlaybackRepairPatch; fields: PlaybackRepairReport['fields'] } {
    const plan = repairFields(options), patch: PlaybackRepairPatch = {};
    if (before.result !== 'read') return { patch, fields: plan };
    const safeIdentity = before.playback.track === 'match' && before.playback.voiceChannel !== 'mismatch';
    const consider = (field: PlaybackRepairField, observed: string, allowed: boolean, write: () => void): void => {
        if (!options[field]) return;
        if (observed === 'unsupported') plan[field] = 'unsupported';
        else if (observed === 'match') plan[field] = 'matched';
        else if (observed !== 'mismatch') plan[field] = 'unknown';
        else if (!safeIdentity || !allowed) plan[field] = 'unsafe';
        else { write(); plan[field] = 'not-confirmed'; }
    };
    consider('volume', before.playback.volume, Number.isFinite(local.volume) && local.volume >= 0 && local.volume <= 1000 &&
        (node.isNodeLink || Number.isInteger(local.volume)), () => { patch.volume = local.volume; });
    consider('paused', before.playback.paused, local.track !== null && (local.paused || local.playing), () => { patch.paused = local.paused; });
    consider('loudnessNormalizer', before.nativeAudio.controls.loudnessNormalizer,
        typeof local.native.loudnessNormalizer === 'boolean', () => { patch.loudnessNormalizer = local.native.loudnessNormalizer; });
    consider('fading', before.nativeAudio.controls.fading, local.native.fading !== undefined,
        () => { patch.fading = normalizeNodeLinkFading(local.native.fading); });
    if (options.filters && node.isNodeLink) plan.filters = 'unsupported';
    else if (options.filters && (before.filters.unverified || before.filters.suspended || Object.values(before.filters.controls).includes('unknown'))) plan.filters = 'unknown';
    else consider('filters', before.filters.status, local.filters !== undefined && !before.filters.unverified && !before.filters.suspended &&
        !Object.values(before.filters.controls).includes('unknown') &&
        Object.keys(local.filters).every(key => key === 'pluginFilters' || node.backend?.featureStatus('filter:' + key.toLowerCase()) !== 'unavailable'),
        () => { patch.filters = structuredClone(local.filters!); });
    return { patch, fields: plan };
}

export function verifyPlaybackRepair(after: PlaybackStateReconciliation, written: PlaybackRepairField[], plan: PlaybackRepairReport['fields']): PlaybackRepairReport['fields'] {
    const result = { ...plan };
    for (const field of fields.filter(key => written.includes(key) || plan[key] === 'matched')) {
        const observed = field === 'filters' ? after.filters.status : field === 'loudnessNormalizer' || field === 'fading' ? after.nativeAudio.controls[field] : after.playback[field];
        result[field] = after.result === 'read' && after.playback.track === 'match' && after.playback.voiceChannel !== 'mismatch' &&
            observed === 'match' && (field !== 'filters' || !after.filters.unverified && !after.filters.suspended) ? (written.includes(field) ? 'confirmed' : 'matched') : 'not-confirmed';
    }
    return result;
}
