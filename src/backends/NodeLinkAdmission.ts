import { HttpError } from '../errors/HttpError';
import type { BackendAdapter } from './BackendAdapter';

// NodeLink 3.10.0 does not send a machine-readable admission scope. Only
// classify its exact guild/operation messages on the matching guild route.
// Unknown versions, messages, IP/session/global pressure and malformed bodies
// retain the existing conservative node-wide circuit policy.
const scopedRejections = new WeakSet<HttpError>();

export function observeGuildAdmission(error: unknown, backend: BackendAdapter | undefined,
    guildId: string | undefined, pathname: string): void {
    if (backend?.kind !== 'nodelink' || backend.version !== '3.10.0' ||
        !guildId || !/^\d{17,20}$/.test(guildId) ||
        !(error instanceof HttpError) || error.statusCode !== 429 ||
        error.retryAfterMs === undefined || error.retryAfterMs <= 0) return;
    const body = error.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return;
    const record = body as Record<string, unknown>;
    if (record.status !== 429 || record.error !== 'Too Many Requests' ||
        record.path !== pathname || typeof record.message !== 'string') return;
    const message = record.message;
    if (message === `Guild ${guildId} rate limit exceeded.` ||
        message === `Guild ${guildId} player is quarantined due to excessive command abuse.` ||
        new RegExp(`^Guild ${guildId} player concurrency limit reached \\(\\d+/\\d+\\)\\. Wait for previous action to finish\\.$`).test(message)) {
        scopedRejections.add(error);
    }
}

export function isGuildAdmissionRejection(error: unknown): boolean {
    return error instanceof HttpError && scopedRejections.has(error);
}
