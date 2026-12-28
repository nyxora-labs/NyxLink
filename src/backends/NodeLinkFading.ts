const sections = ['trackStart', 'trackEnd', 'trackStop', 'seek', 'pause', 'resume'] as const;
const types = new Set(['volume', 'tape', 'scratch', 'both']);
const curves = new Set(['linear', 'exponential', 'logarithmic', 's-curve', 'sine', 'sinusoidal']);
const scratchStyles = new Set(['wash', 'backspin', 'baby', 'start', 'stop', 'random']);

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function duration(value: unknown): boolean {
    return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

/** Validate the public REST fading payload without inventing separate tape/scratch routes. */
export function validateNodeLinkFading(value: unknown): void {
    if (!record(value) || (value.enabled !== undefined && typeof value.enabled !== 'boolean')) throw new TypeError('Invalid NodeLink fading configuration');
    for (const name of sections) {
        const section = value[name];
        if (section === undefined) continue;
        if (!record(section) || !duration(section.duration) ||
            (section.type !== undefined && (typeof section.type !== 'string' || !types.has(section.type))) ||
            (section.curve !== undefined && (typeof section.curve !== 'string' ||
                (!curves.has(section.curve) && !(section.type === 'scratch' && scratchStyles.has(section.curve)))))) {
            throw new TypeError('Invalid NodeLink fading section: ' + name);
        }
    }
    const ducking = value.ducking;
    if (ducking !== undefined && (!record(ducking) || !duration(ducking.duration) ||
        (ducking.enabled !== undefined && typeof ducking.enabled !== 'boolean') ||
        (ducking.curve !== undefined && (typeof ducking.curve !== 'string' || !curves.has(ducking.curve))) ||
        (ducking.targetVolume !== undefined && (typeof ducking.targetVolume !== 'number' || !Number.isFinite(ducking.targetVolume) ||
            ducking.targetVolume < 0 || ducking.targetVolume > 1)))) {
        throw new TypeError('Invalid NodeLink ducking configuration');
    }
}
