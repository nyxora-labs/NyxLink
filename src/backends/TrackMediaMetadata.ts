import type { ITrackInfo } from '../typings/Interfaces';
import { readNodeLinkMediaMetadata } from './NodeLinkMediaMetadata';

/** Read-only, backend-independent metadata. URLs are references, never fetched. */
export interface TrackMediaMetadata {
    sourceName?: string;
    title: string;
    author: string;
    durationMs?: number;
    isrc?: string;
    isrcConflict?: boolean;
    artworkUrl?: string;
    album?: { name?: string; url?: string; artworkUrl?: string };
    artists?: Array<{ name: string; url?: string; artworkUrl?: string }>;
    canvas?: { url: string; id?: string; uri?: string };
    motionArtwork?: { url: string; scope?: 'track' | 'album' };
    previewUrl?: string;
    isPreview?: boolean;
}

const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown): string | undefined =>
    typeof value === 'string' && value.length <= 16384 && value.trim() ? value.trim() : undefined;
function safeUrl(value: unknown, allowHttp = false): string | undefined {
    if (typeof value !== 'string' || value.length > 8192) return undefined;
    try {
        const url = new URL(value);
        return (url.protocol === 'https:' || allowHttp && url.protocol === 'http:') && !url.username && !url.password ? value : undefined;
    } catch { return undefined; }
}
function canonicalIsrc(value: unknown): string | undefined {
    const code = typeof value === 'string' ? value.trim().replaceAll('-', '').toUpperCase() : '';
    return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code) ? code : undefined;
}
function matchingMedia(info: ITrackInfo, pluginInfo: unknown) {
    if (!record(pluginInfo) || !record(pluginInfo.media)) return undefined;
    const source = str(info.sourceName)?.toLowerCase();
    if (!source || str(pluginInfo.media.provider)?.toLowerCase() !== source) return undefined;
    return pluginInfo.media;
}

/** Only recording identifiers from the track itself and matching provider metadata. */
export function readRecordingIdentity(info: ITrackInfo, pluginInfo: unknown): { isrc?: string; conflict: boolean } {
    const media = matchingMedia(info, pluginInfo);
    const ids = media && record(media.identifiers) ? media.identifiers : undefined;
    const primary = canonicalIsrc(info.isrc);
    const secondary = canonicalIsrc(ids?.isrc);
    if (primary && secondary && primary !== secondary) return { conflict: true };
    return { isrc: primary ?? secondary, conflict: false };
}

export function readTrackMediaMetadata(info: ITrackInfo, pluginInfo: unknown): TrackMediaMetadata {
    const plugin = record(pluginInfo) ? pluginInfo : {};
    const source = str(info.sourceName);
    const provider = source?.toLowerCase();
    const rich = matchingMedia(info, plugin) ? readNodeLinkMediaMetadata(plugin) : undefined;
    const identity = readRecordingIdentity(info, plugin);
    const result: TrackMediaMetadata = {
        sourceName: source, title: str(info.title) ?? '', author: str(info.author) ?? '',
        durationMs: Number.isFinite(info.length) && info.length >= 0 ? info.length : undefined,
        isrc: identity.isrc, isrcConflict: identity.conflict || undefined,
        artworkUrl: safeUrl(info.artworkUrl, true) ?? rich?.artwork?.[0]?.url,
        previewUrl: safeUrl(rich?.catalog?.previewUrl) ?? safeUrl(plugin.previewUrl),
        isPreview: typeof plugin.isPreview === 'boolean' ? plugin.isPreview : undefined,
    };
    const album = { name: rich?.album?.name ?? str(plugin.albumName),
        url: rich?.album?.url ?? safeUrl(plugin.albumUrl),
        artworkUrl: rich?.album?.artwork?.[0]?.url ?? safeUrl(plugin.albumArtUrl) };
    if (album.name || album.url || album.artworkUrl) result.album = album;
    if (rich?.artists.length) {
        result.artists = rich.artists.map(artist => ({ name: artist.name, url: artist.url, artworkUrl: artist.artwork?.[0]?.url }));
    }
    if (rich?.canvas) result.canvas = { url: rich.canvas.url, id: rich.canvas.id, uri: rich.canvas.uri };
    if (rich?.motionArtwork) result.motionArtwork = { url: rich.motionArtwork.url, scope: rich.motionArtwork.scope };
    // Native NodeLink 3.10 Spotify Canvas uses a flat canvasesList rather than media.canvas.
    if (provider === 'spotify' && !result.canvas && record(plugin.canvas) && Array.isArray(plugin.canvas.canvasesList)) {
        for (const item of plugin.canvas.canvasesList.slice(0, 256)) {
            if (!record(item) || item.trackUri !== 'spotify:track:' + info.identifier) continue;
            const url = safeUrl(item.canvasUrl);
            if (!url) continue;
            result.canvas = { url, id: str(item.id), uri: str(item.canvasUri) };
            if (!result.artists && record(item.artist)) {
                const name = str(item.artist.artistName);
                if (name) result.artists = [{ name, artworkUrl: safeUrl(item.artist.artistImgUrl) }];
            }
            break;
        }
    }
    // Native Apple Music does not distinguish track from album editorial video.
    if (provider === 'applemusic' && !result.motionArtwork) {
        const url = safeUrl(plugin.hlsVideoUrl);
        if (url) result.motionArtwork = { url };
    }
    const artistUrl = safeUrl(plugin.artistUrl), artistArtworkUrl = safeUrl(plugin.artistArtworkUrl);
    if (!result.artists && result.author && (artistUrl || artistArtworkUrl)) {
        result.artists = [{ name: result.author, url: artistUrl, artworkUrl: artistArtworkUrl }];
    }
    return result;
}
