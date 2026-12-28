import { disabledSource } from '../search/SourceRouting';

/** One provider/alias policy for search, playback, preloads, mixer and recovery. */
export function isDisabledSource(source: string | undefined, disabledSources?: readonly string[]): boolean {
    return typeof source === 'string' && !!disabledSources && disabledSource(source, disabledSources);
}
