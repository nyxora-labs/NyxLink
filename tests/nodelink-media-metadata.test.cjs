'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Track, readNodeLinkMediaMetadata } = require('../dist/index.js');
const media = () => ({provider:'spotify', artists:[{name:'Artist', artwork:[{url:'https://example.com/artist.jpg',width:640}], biography:{text:'Bio'}}], album:{name:'Album',artwork:[{url:'https://example.com/album.jpg'}]}, canvas:{url:'https://example.com/canvas.mp4'}, motionArtwork:{url:'https://example.com/motion.mp4',scope:'album',variants:[{url:'https://example.com/v.mp4',aspectRatio:'3:4'}]}, colors:{dark:'#123ABC',palette:{bestFit:'dark',dark:{highContrast:{textBase:'#FFFFFF'}}}}, catalog:{explicit:false,genres:['rock'],audioSpecifications:{hiRes:true}}, identifiers:{isrc:'USABC1234567'}, credits:[{name:'Artist',role:'composer'}]});
test('media projection is optional for legacy or malformed tracks',()=>{for(const input of [null,{}, {media:{}},{media:{provider:'spotify',artists:null}}])assert.equal(readNodeLinkMediaMetadata(input),undefined);});
test('reads rich media, preserves provider fields and does not share mutable data',()=>{const input={media:media()};const result=readNodeLinkMediaMetadata(input);assert.equal(result.artists[0].artwork[0].width,640);assert.equal(result.motionArtwork.variants[0].aspectRatio,'3:4');assert.equal(result.catalog.audioSpecifications.hiRes,true);assert.equal(result.colors.palette.dark.highContrast.textBase,'#FFFFFF');result.artists[0].artwork[0].width=1;assert.equal(input.media.artists[0].artwork[0].width,640);});
test('rejects unsafe URLs, invalid dimensions, invalid palettes and malformed rows',()=>{const input=media();input.artists.push(null,{name:'bad',artwork:[{url:'javascript:alert(1)'},{url:'https://user:pass@example.com'},{url:'https://example.com/ok',width:-1}]});input.canvas.url='file:///tmp/test';input.colors.dark='not a color';input.identifiers.isrc='invalid';const result=readNodeLinkMediaMetadata({media:input});assert.equal(result.canvas,undefined);assert.equal(result.colors.dark,undefined);assert.equal(result.identifiers.isrc,undefined);assert.equal(result.artists[1].artwork.length,1);assert.equal(result.artists[1].artwork[0].width,undefined);});
test('bounds provider collection projections',()=>{const result=readNodeLinkMediaMetadata({media:{provider:'x',artists:Array.from({length:300},(_,i)=>({name:String(i)}))}});assert.equal(result.artists.length,256);});
test('Track accessor works without changing original pluginInfo or legacy thumbnail',()=>{const input=media();const track=new Track({encoded:'encoded',title:'Track',author:'Artist',duration:1000,pluginInfo:{media:input},artworkUrl:'https://example.com/legacy.jpg'},undefined,undefined,[]);assert.equal(track.getNodeLinkMediaMetadata().provider,'spotify');assert.equal(track.thumbnail,'https://example.com/legacy.jpg');assert.equal(track.toJSON().pluginInfo.media,input);});

const fixtureTrack = (sourceName, pluginInfo, extra = {}) => new Track({
    encoded: 'fixture', title: 'Synthetic fixture', author: 'Fixture artist',
    identifier: 'fixture-id', sourceName, duration: 120000, pluginInfo, ...extra
}, undefined, undefined, ['title']);
test('unified view recognizes released Spotify Canvas only for its own track', () => {
    const pluginInfo = { canvas: { canvasesList: [
        {trackUri:'spotify:track:another-id',canvasUrl:'https://example.com/wrong.mp4'},
        {trackUri:'spotify:track:fixture-id',canvasUrl:'https://example.com/right.mp4',id:'fixture-canvas',
         artist:{artistName:'Fixture artist',artistImgUrl:'https://example.com/artist.png'}}
    ] }};
    const track = fixtureTrack('spotify', pluginInfo);
    const view = track.getMediaMetadata();
    assert.equal(view.sourceName, 'spotify');
    assert.equal(view.canvas.url, 'https://example.com/right.mp4');
    assert.equal(view.artists[0].name, 'Fixture artist');
    assert.equal(view.durationMs,120000);
    view.canvas.url = 'https://example.com/changed';
    assert.equal(pluginInfo.canvas.canvasesList[1].canvasUrl,'https://example.com/right.mp4');
    assert.equal(fixtureTrack('youtube',pluginInfo).getMediaMetadata().canvas,undefined);
});
test('unified view preserves Apple Music scope uncertainty and Deezer/LavaSrc fields', () => {
    const apple = fixtureTrack('applemusic',{albumName:'Fixture album',hlsVideoUrl:'https://example.com/motion.m3u8',previewUrl:'https://example.com/preview.aac'}).getMediaMetadata();
    assert.deepEqual(apple.motionArtwork,{url:'https://example.com/motion.m3u8'});
    assert.equal(apple.album.name,'Fixture album');
    assert.equal(apple.previewUrl,'https://example.com/preview.aac');
    const deezer = fixtureTrack('deezer',{albumName:'Fixture album',albumUrl:'https://example.com/album',artistUrl:'https://example.com/artist',artistArtworkUrl:'https://example.com/artist.jpg',isPreview:true}).getMediaMetadata();
    assert.equal(deezer.album.url,'https://example.com/album');
    assert.equal(deezer.artists[0].artworkUrl,'https://example.com/artist.jpg');
    assert.equal(deezer.isPreview,true);
    const unsafe = fixtureTrack('applemusic',{hlsVideoUrl:'file:///tmp/fixture',previewUrl:'https://user:pass@example.com/fixture',artistUrl:'javascript:alert(1)'}).getMediaMetadata();
    assert.equal(unsafe.motionArtwork,undefined);
    assert.equal(unsafe.previewUrl,undefined);
    assert.equal(unsafe.artists,undefined);
});
test('unified view flags conflicting ISRCs and ignores unrelated rich provider metadata', () => {
    const plugin = {media:media()};
    assert.equal(fixtureTrack('spotify',plugin).getMediaMetadata().isrc,'USABC1234567');
    const conflict = fixtureTrack('spotify',plugin,{isrc:'GBABC1234567'}).getMediaMetadata();
    assert.equal(conflict.isrc,undefined);
    assert.equal(conflict.isrcConflict,true);
    const wrong = fixtureTrack('youtube',plugin).getMediaMetadata();
    assert.equal(wrong.isrc,undefined);
    assert.equal(wrong.canvas,undefined);
});
