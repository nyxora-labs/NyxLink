import type { IPlayerConfig } from '../typings/Interfaces';
import { normalizeNodeLinkFading } from '../backends/NodeLinkFading';

type NativePreferences = Pick<IPlayerConfig, 'fading' | 'loudnessNormalizer' | 'ducking' | 'audioTrackId'>;

/** The default audio selection is independent of the active track selection and remote state. */
export function normalizeNativeAudioPreferences(input: { fading?: unknown; loudnessNormalizer?: unknown; ducking?: unknown; audioTrackId?: unknown }): NativePreferences {
    const result: NativePreferences = {};
    if (input.fading !== undefined) result.fading = normalizeNodeLinkFading(input.fading);
    if (input.loudnessNormalizer !== undefined) {
        if (typeof input.loudnessNormalizer !== 'boolean') throw new TypeError('Invalid loudness normalizer state');
        result.loudnessNormalizer = input.loudnessNormalizer;
    }
    if (input.ducking !== undefined) {
        if (typeof input.ducking !== 'boolean') throw new TypeError('Invalid ducking toggle');
        result.ducking = input.ducking;
    }
    if (input.audioTrackId !== undefined) {
        if (typeof input.audioTrackId !== 'string') throw new TypeError('Invalid default audio track ID');
        result.audioTrackId = input.audioTrackId;
    }
    return result;
}
