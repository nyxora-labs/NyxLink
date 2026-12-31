/** Source terms transcribed from the NodeLink 3.10.0 source catalog
 * (c776933) and checked unchanged at dev 496ae64. No provider access is implied.
 * Keep legacy/custom prefixes and overlapping Lavalink plugin terms distinct.
 */
const prefixes: Readonly<Record<string, string>> = Object.freeze({
    youtube: 'ytsearch', youtubemusic: 'ytmsearch', ytmusic: 'ytmsearch', soundcloud: 'scsearch',
    spotify: 'spsearch', deezer: 'dzsearch', applemusic: 'amsearch', tidal: 'tdsearch',
    amazonmusic: 'azsearch', lastfm: 'lfsearch', shazam: 'shsearch', songlink: 'slsearch',
    qqmusic: 'qqsearch', netease: 'ntsearch', jiosaavn: 'jssearch', qobuz: 'qbsearch',
    yandexmusic: 'ymsearch', vkmusic: 'vksearch', bandcamp: 'bcsearch',
    audiomack: 'admsearch', anghami: 'agsearch',
    chzzk: 'chsearch', zingmp3: 'zmsearch', zing: 'zmsearch', qq: 'qqsearch',
    audius: 'ausearch', bilibili: 'bilisearch', bluesky: 'bksearch', gaana: 'gnsearch',
    googledrive: 'gdsearch', iheartradio: 'ihsearch', letrasmus: 'lmsearch',
    mixcloud: 'mcsearch', monochrome: 'mcsearch', nicovideo: 'ncsearch',
    pandora: 'pdsearch', 'google-tts': 'gtts'
});
const catalog: Readonly<Record<string, readonly string[]>> = Object.freeze({
    amazonmusic: ['azsearch', 'amsearch'], anghami: ['agsearch'], applemusic: ['amsearch'],
    audiomack: ['admsearch'], audius: ['ausearch'], bandcamp: ['bcsearch'],
    bilibili: ['bilisearch'], bluesky: ['bksearch'], chzzk: ['chsearch', 'chzzksearch'],
    deezer: ['dzsearch', 'dzisrc', 'dzrec'], eternalbox: ['ebox', 'jukebox'],
    flowery: ['ftts'], gaana: ['gnsearch', 'gaanasearch'], genius: [],
    'google-tts': ['gtts', 'speak', 'tts'], googledrive: ['gdsearch'], http: [],
    iheartradio: ['ihsearch'], instagram: [], jiosaavn: ['jssearch', 'jsrec'], kwai: [],
    lastfm: ['lfsearch'], lazypytts: ['lazytts'], letrasmus: ['lmsearch', 'lmrec'], local: [],
    mixcloud: ['mcsearch'], monochrome: ['mcsearch'], netease: ['ntsearch'], newgrounds: [],
    nicovideo: ['ncsearch'], pandora: ['pdsearch'], pinterest: [], pipertts: [],
    qobuz: ['qbsearch', 'qbisrc', 'qbrec'], qqmusic: ['qqsearch', 'qq'], reddit: [], rss: [],
    shazam: ['shsearch', 'szsearch'], songlink: ['slsearch'], soundcloud: ['scsearch'],
    spotify: ['spsearch', 'spsuggest', 'sprec', 'spsimilar'], telegram: [],
    tidal: ['tdsearch', 'tdrec'], tiktok: [], tumblr: [], twitch: [], twitter: [], vimeo: [],
    vkmusic: ['vksearch', 'vkrec'], yandexmusic: ['ymsearch', 'ymrec'],
    youtube: ['ytsearch', 'ytmsearch', 'ytrec', 'ytmusic', 'youtubemusic'],
    zingmp3: ['zmsearch', 'zingsearch', 'zing']
});
const termProviders = new Map<string, string[]>();
for (const [provider, terms] of Object.entries(catalog)) {
    for (const term of [provider, ...terms]) {
        const existing = termProviders.get(term) ?? [];
        if (!existing.includes(provider)) existing.push(provider);
        termProviders.set(term, existing);
    }
}
const nodeLinkOnly = new Set([
    'admsearch', 'bcsearch', 'vksearch', 'azsearch', 'lfsearch', 'shsearch', 'szsearch', 'slsearch', 'tdrec', 'ytrec', 'dzrec',
    'qqsearch', 'ntsearch', 'agsearch', 'chsearch', 'chzzksearch', 'zmsearch', 'zingsearch',
    'ausearch', 'bilisearch', 'bksearch', 'gnsearch', 'gaanasearch', 'gdsearch', 'ihsearch',
    'lmsearch', 'lmrec', 'mcsearch', 'ncsearch', 'pdsearch', 'dzisrc', 'jsrec', 'qbrec',
    'spsuggest', 'spsimilar', 'vkrec', 'ymrec', 'eternalbox', 'ebox', 'jukebox',
    'flowery', 'ftts', 'gtts', 'speak', 'tts', 'lazypytts', 'lazytts', 'pipertts'
]);
const urlOnly = new Set(['genius','http','instagram','kwai','newgrounds','pinterest','reddit','rss',
    'telegram','tiktok','tumblr','twitch','twitter','vimeo']);
export function sourcePrefix(source: string): string {
    const key = source.toLowerCase();
    return Object.hasOwn(prefixes, key) ? prefixes[key] : key;
}
function identities(source: string): readonly string[] {
    const key = source.toLowerCase();
    return termProviders.get(key) ?? termProviders.get(sourcePrefix(key)) ?? [];
}
export function sourceProvider(source: string): string | undefined {
    const candidates = identities(source);
    return candidates.length === 1 ? candidates[0] : undefined;
}
export function requiresNodeLink(source: string): boolean { return nodeLinkOnly.has(sourcePrefix(source)); }
export function isUrlOnlySource(source: string): boolean { return urlOnly.has(source.toLowerCase()); }
export function disabledSource(source: string, disabled: readonly string[]): boolean {
    const key = source.toLowerCase(), providers = identities(key);
    return disabled.some(item => {
        const name = item.toLowerCase();
        return name === key || providers.some(provider => identities(name).includes(provider));
    });
}
/** Named requests for a colliding native term need positive disambiguation.
 * Explicit raw terms stay available to operators; disabled-source rules still apply.
 */
export function assertNamedSourceRoute(requested: string, supports: (provider: string) => boolean): void {
    const key = requested.toLowerCase();
    if (key === 'mixcloud' || key === 'monochrome') {
        const other = key === 'mixcloud' ? 'monochrome' : 'mixcloud';
        if (!supports(key) || supports(other)) throw new Error('Ambiguous mcsearch provider; select a node advertising only the requested provider');
    }
    if (key === 'applemusic' && supports('amazonmusic')) {
        throw new Error('Ambiguous amsearch provider; select a node without the colliding Amazon Music source');
    }
}
