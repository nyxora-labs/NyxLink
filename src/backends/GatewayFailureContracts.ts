/** Fields which can cause recovery or destructive player changes. */
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const optionalText = (v: unknown): boolean => v === undefined || v === null || typeof v === 'string';
const trackReference = (v: unknown): boolean => v === undefined || v === null ||
    object(v) && typeof v.encoded === 'string' && v.encoded.length > 0;

/** Legacy trackless frames are accepted as observations, but explicit null is never a current-track identity. */
export function validTrackStuck(value: unknown): boolean {
    return object(value) && trackReference(value.track) && count(value.thresholdMs) && optionalText(value.reason);
}
export function validTrackException(value: unknown): boolean {
    if (!object(value) || !trackReference(value.track) || !object(value.exception)) return false;
    const e = value.exception;
    return (e.severity === 'common' || e.severity === 'suspicious' || e.severity === 'fault') &&
        optionalText(e.message) && optionalText(e.cause) && optionalText(e.causeStackTrace);
}
export function validVoiceClose(value: unknown): boolean {
    return object(value) && count(value.code) && typeof value.reason === 'string' && typeof value.byRemote === 'boolean';
}
