const test = require('node:test');
const assert = require('node:assert/strict');
const { SearchService } = require('../dist/src/search/SearchService');
const { sourcePrefix, sourceProvider, disabledSource, requiresNodeLink } = require('../dist/src/search/SourceRouting');
const { BackendDetector } = require('../dist');
const empty = { loadType: 'empty', data: {} };

function fixture(options = {}, response = empty) {
    const calls = [], selections = [];
    let nativeCalls = 0;
    const node = {
        identifier: 'node', connected: true, sessionId: 's',
        backend: BackendDetector.detect({ version: { semver: '3.10.0' }, isNodelink: true }),
        assertFeature() {},
        rest: { async loadTracks(identifier) { calls.push(identifier); return response; } }
    };
    const manager = { options, emit() {}, nodes: { nodes: new Map([['node', node]]), findNode(options) { selections.push(options); return node; } } };
    const service = new SearchService(manager, async () => { nativeCalls++; return null; });
    return { calls, selections, service, node, nativeCalls: () => nativeCalls };
}

test('selected international aliases resolve to verified NodeLink prefixes', async () => {
    const f = fixture({ search: { sourceHealth: true } });
    try {
        for (const [alias, prefix] of [['AmazonMusic','azsearch'],['lastfm','lfsearch'],['shazam','shsearch'],['songlink','slsearch']]) {
            assert.equal(sourcePrefix(alias), prefix);
            assert.ok(requiresNodeLink(alias));
            await f.service.search({ query: 'artist', source: alias });
            assert.equal(f.calls.at(-1), prefix + ':artist');
            assert.equal(f.selections.at(-1).backend, 'nodelink');
            assert.equal(f.selections.at(-1).preferSource, alias.toLowerCase());
        }
    } finally { f.service.close(); }
});
test('explicit backend search never invokes a local provider', async () => {
    const f = fixture();
    try {
        await f.service.search({ query: 'artist', source: 'spsearch', node: 'node' });
        assert.equal(f.nativeCalls(), 0);
        assert.deepEqual(f.calls, ['spsearch:artist']);
    } finally { f.service.close(); }
});
test('disabled provider aliases cannot trigger provider requests or fallback', async () => {
    assert.ok(disabledSource('azsearch', ['AmazonMusic']));
    assert.ok(disabledSource('sprec', ['spotify']));
    const f = fixture({ sources: { disabledSources: ['AmazonMusic','spotify'] }, search: { fallbackPlatforms: ['spsearch','youtube'] } });
    try {
        await assert.rejects(f.service.search({ query: 'song', source: 'azsearch' }), /disabled/);
        assert.equal(f.nativeCalls(), 0);
        await f.service.search({ query: 'song', source: 'soundcloud' });
        assert.deepEqual(f.calls, ['scsearch:song', 'ytsearch:song']);
    } finally { f.service.close(); }
});
test('upstream provider errors are not reinterpreted as empty search results', async () => {
    const f = fixture({ search: { fallbackPlatforms: ['youtube'] } }, { loadType: 'error', data: { message: 'provider rejected', severity: 'fault' } });
    try {
        const result = await f.service.search({ query: 'song', source: 'soundcloud' });
        assert.equal(result.loadType, 'error');
        assert.deepEqual(f.calls, ['scsearch:song']);
    } finally { f.service.close(); }
});

// NodeLink v3.10.0 sourceCatalog: exact release c7769333e72a57d287de7fe7c3e7a9b98cd7ab10.
test('NodeLink 3.10 international search aliases preserve routing and disabled-provider policy', async () => {
    const f = fixture({ search: { sourceHealth: true } });
    const cases = [
        ['Chzzk', 'chsearch', 'chzzk'], ['chzzksearch', 'chzzksearch', 'chzzk'],
        ['ZingMP3', 'zmsearch', 'zingmp3'], ['zing', 'zmsearch', 'zingmp3'],
        ['zingsearch', 'zingsearch', 'zingmp3'], ['qq', 'qqsearch', 'qqmusic'],
        ['QQMusic', 'qqsearch', 'qqmusic']
    ];
    try {
        for (const [alias, prefix, provider] of cases) {
            assert.equal(sourcePrefix(alias), prefix);
            assert.equal(sourceProvider(alias), provider);
            assert.ok(requiresNodeLink(alias));
            assert.ok(disabledSource(alias, [provider]));
            assert.ok(disabledSource(provider, [alias]));
            await f.service.search({ query: 'fixture', source: alias });
            assert.equal(f.calls.at(-1), prefix + ':fixture');
            assert.equal(f.selections.at(-1).backend, 'nodelink');
            assert.equal(f.selections.at(-1).preferSource, provider);
        }
    } finally { f.service.close(); }
});


test('released NodeLink catalog routes previously missing provider names and recommendation terms', async () => {
    const f = fixture({search:{sourceHealth:true}});
    const cases = [
      ['Audius','ausearch','audius'],['Bilibili','bilisearch','bilibili'],['Bluesky','bksearch','bluesky'],
      ['Gaana','gnsearch','gaana'],['gaanasearch','gaanasearch','gaana'],
      ['GoogleDrive','gdsearch','googledrive'],['iHeartRadio','ihsearch','iheartradio'],
      ['LetrasMus','lmsearch','letrasmus'],['lmrec','lmrec','letrasmus'],
      ['NicoVideo','ncsearch','nicovideo'],['Pandora','pdsearch','pandora'],
      ['dzisrc','dzisrc','deezer'],['jsrec','jsrec','jiosaavn'],['qbrec','qbrec','qobuz'],
      ['spsuggest','spsuggest','spotify'],['spsimilar','spsimilar','spotify'],
      ['vkrec','vkrec','vkmusic'],['ymrec','ymrec','yandexmusic'],
      ['ebox','ebox','eternalbox'],['lazytts','lazytts','lazypytts'],['gtts','gtts','google-tts']
    ];
    try {
        for (const [alias,prefix,provider] of cases) {
            assert.equal(sourcePrefix(alias),prefix);
            assert.equal(sourceProvider(alias),provider);
            assert.ok(requiresNodeLink(alias));
            assert.ok(disabledSource(alias,[provider]));
            assert.ok(disabledSource(provider,[alias]));
            await f.service.search({query:'synthetic fixture',source:alias});
            assert.equal(f.calls.at(-1),prefix+':synthetic fixture');
            assert.equal(f.selections.at(-1).backend,'nodelink');
            assert.equal(f.selections.at(-1).preferSource,provider);
        }
    } finally { f.service.close(); }
});

test('colliding terms do not fabricate a provider or bypass a disabled provider policy', async () => {
    assert.equal(sourceProvider('mcsearch'),undefined);
    assert.equal(sourceProvider('amsearch'),undefined);
    assert.ok(disabledSource('mcsearch',['mixcloud']));
    assert.ok(disabledSource('mcsearch',['monochrome']));
    assert.ok(disabledSource('amsearch',['amazonmusic']));
    assert.ok(disabledSource('amsearch',['applemusic']));
    assert.equal(disabledSource('applemusic',['amazonmusic']),false);
    const f=fixture({sources:{disabledSources:['amazonmusic']}});
    try {
        await assert.rejects(f.service.search({query:'fixture',source:'applemusic'}),/disabled/);
        assert.deepEqual(f.calls,[]);
    } finally { f.service.close(); }
});

test('named colliding sources require an unambiguous advertised NodeLink provider', async () => {
    const f=fixture();
    try {
        await assert.rejects(f.service.search({query:'fixture',source:'mixcloud'}),/ambiguous mcsearch/i);
        f.node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true,sourceManagers:['mixcloud']});
        await f.service.search({query:'fixture',source:'mixcloud'});
        assert.equal(f.calls.at(-1),'mcsearch:fixture');
        await assert.rejects(f.service.search({query:'fixture',source:'monochrome'}),/ambiguous mcsearch/i);
        f.node.backend=BackendDetector.detect({version:{semver:'3.10.0'},isNodelink:true,sourceManagers:['mixcloud','monochrome','applemusic','amazonmusic']});
        await assert.rejects(f.service.search({query:'fixture',source:'mixcloud'}),/ambiguous mcsearch/i);
        await assert.rejects(f.service.search({query:'fixture',source:'applemusic'}),/ambiguous amsearch/i);
        await f.service.search({query:'fixture',source:'mcsearch'});
        assert.equal(f.calls.at(-1),'mcsearch:fixture');
    } finally { f.service.close(); }
});

test('URL-only providers are not assigned fictional search prefixes', async () => {
    const f=fixture();
    try {
        for(const provider of ['instagram','tiktok','vimeo','reddit','pinterest','twitch']){
            await assert.rejects(f.service.search({query:'fixture',source:provider}),/requires a URL/i);
        }
        assert.equal(f.nativeCalls(),0);
        assert.deepEqual(f.calls,[]);
    } finally { f.service.close(); }
});

test('shared source policy covers raw and canonical aliases consistently',()=>{
    const {isDisabledSource}=require('../dist/src/tracks/SourcePolicy');
    for(const [track,disabled] of [['bilibili','bilisearch'],['spotify','spsimilar'],['youtube','ytmusic'],['qobuz','qbrec'],['monochrome','mcsearch'],['zingmp3','zingsearch']]){
        assert.ok(isDisabledSource(track,[disabled]));
    }
    assert.equal(isDisabledSource('applemusic',['amazonmusic']),false);
    assert.equal(isDisabledSource('soundcloud',['spotify']),false);
});
