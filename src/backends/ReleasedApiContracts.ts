import type { INodeStats } from '../typings/Interfaces';
import type { BackendKind } from './BackendAdapter';

type SessionPatch = { resuming: boolean; timeout?: number };

/** Lavalink 4.3 requires a strictly positive whole-second timeout when supplied.
 * The field is optional; disabling resumption with zero leaves the last timeout intact.
 * NodeLink 3.10 accepts zero and fractional seconds. Preserve historical/unknown adapters.
 */
export function prepareSessionPatch(
    kind: BackendKind | undefined, version: string | undefined, resuming: boolean, timeout: number,
): SessionPatch {
    if (typeof resuming !== 'boolean' || !Number.isFinite(timeout) || timeout < 0) {
        throw new TypeError('Invalid session resumption configuration');
    }
    const match = version?.match(/^(\d+)\.(\d+)\.\d+(?:[-+].*)?$/);
    const strictLavalink = kind === 'lavalink' && match !== undefined && match !== null &&
        (Number(match[1]) > 4 || (Number(match[1]) === 4 && Number(match[2]) >= 3));
    if (!strictLavalink) return { resuming, timeout };
    if (timeout === 0) {
        if (resuming) throw new RangeError('Lavalink requires a positive timeout to resume a session');
        return { resuming };
    }
    // Configuration is expressed in milliseconds by Manager; round up rather
    // than silently shortening a caller's requested resumption window.
    const seconds = Math.ceil(timeout);
    if (!Number.isSafeInteger(seconds)) throw new RangeError('Invalid Lavalink session timeout');
    return { resuming, timeout: seconds };
}

/** Only a single byte range is accepted, for decoded and original representations.
 * Native NodeLink gives a valid Range precedence over body position.
 */
export function validateLoadStreamRange(range: string | undefined, clientTrim: boolean): void {
    if (range === undefined) return;
    if (clientTrim) throw new TypeError('HTTP Range cannot be combined with client PCM trimming');
    const match = typeof range === 'string' && range.length <= 64
        ? /^bytes=(?:(\d+)-(\d*)|-(\d+))$/i.exec(range) : null;
    if (!match || match[0] !== range) throw new TypeError('Invalid single HTTP byte range');
    const [, start, end, suffix] = match;
    if (suffix !== undefined) {
        if (!Number.isSafeInteger(Number(suffix)) || Number(suffix) <= 0) throw new TypeError('Invalid HTTP byte suffix');
    } else if (!Number.isSafeInteger(Number(start)) ||
        (end !== '' && (!Number.isSafeInteger(Number(end)) || Number(end) < Number(start)))) {
        throw new TypeError('Invalid HTTP byte range bounds');
    }
}

/** NodeLink reports nodelinkLoad rather than lavalinkLoad. Keep the legacy SDK
 * field usable without losing the original native metrics or changing Lavalink.
 * Never synthesize a measurement when the server did not send a finite value.
 */
export function normalizeBackendStats(kind: BackendKind | undefined, stats: INodeStats): INodeStats {
    if (kind !== 'nodelink' || !stats?.cpu || stats.cpu.lavalinkLoad !== undefined ||
        typeof stats.cpu.nodelinkLoad !== 'number' || !Number.isFinite(stats.cpu.nodelinkLoad)) return stats;
    return { ...stats, cpu: { ...stats.cpu, lavalinkLoad: stats.cpu.nodelinkLoad } };
}

/** Both pinned backends accept omitting either session field. The strict native API
 * does not round or synthesize timeouts; keep the legacy helper's rounding policy separate.
 */
export interface SessionPatchOptions {
    resuming?: boolean;
    timeout?: number;
}

export function preparePartialSessionPatch(kind: BackendKind, patch: SessionPatchOptions): SessionPatchOptions {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        Object.keys(patch).some(key => key !== 'resuming' && key !== 'timeout') ||
        (patch.resuming !== undefined && typeof patch.resuming !== 'boolean') ||
        (patch.timeout !== undefined && (typeof patch.timeout !== 'number' || !Number.isFinite(patch.timeout) || patch.timeout < 0))) {
        throw new TypeError('Invalid partial session patch');
    }
    if (kind === 'lavalink' && patch.timeout !== undefined && (!Number.isSafeInteger(patch.timeout) || patch.timeout <= 0)) {
        throw new RangeError('Lavalink requires a positive whole-second session timeout');
    }
    return { ...(patch.resuming === undefined ? {} : { resuming: patch.resuming }),
        ...(patch.timeout === undefined ? {} : { timeout: patch.timeout }) };
}

