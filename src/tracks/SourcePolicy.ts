/** Normalize documented source aliases consistently across higher-level audio operations. */
export function isDisabledSource(source: string | undefined, disabledSources?: readonly string[]): boolean {
    if (!source || !disabledSources) return false;
    const canonical = (name: string) => name.toLowerCase() === 'ytmusic' ? 'youtubemusic' : name.toLowerCase();
    return disabledSources.some(name => canonical(name) === canonical(source));
}
