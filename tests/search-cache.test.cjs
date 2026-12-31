const test=require('node:test');
const assert=require('node:assert/strict');
const {SearchCache,searchCachePolicy}=require('../dist/src/search/SearchCache');
const item=(text='small')=>({loadType:'track',data:{encoded:'track',info:{title:text},userData:{requester:'private',custom:'retained'}}});
const size=(key,response)=>{const copy=structuredClone(response);delete copy.data.userData.requester;return Buffer.byteLength(key)+Buffer.byteLength(JSON.stringify(copy));};

test('serialized byte budget includes UTF-8 keys and values, and evicts LRU only as needed',()=>{
 const cache=new SearchCache(), value=item('日本語🌙'), bytes=size('α',value);
 const policy=searchCachePolicy({ttlMs:1000,maxEntries:10,maxBytes:bytes*2});
 cache.set('α',1,value,policy,0);cache.set('β',1,value,policy,0);
 assert.equal(cache.bytes,bytes*2);
 assert.equal(cache.get('α',policy,1).data.info.title,'日本語🌙');
 cache.set('γ',1,value,policy,2);
 assert.equal(cache.get('β',policy,2),undefined);
 assert.ok(cache.get('α',policy,2));assert.ok(cache.get('γ',policy,2));assert.equal(cache.bytes,bytes*2);
});

test('oversized and non-JSON results bypass caching without evicting useful entries',()=>{
 const cache=new SearchCache(), value=item();
 const policy=searchCachePolicy({ttlMs:1000,maxEntries:2,maxBytes:size('one',value)*2});
 cache.set('one',1,value,policy,0);
 cache.set('large',1,item('x'.repeat(10000)),policy,1);
 for(const metadata of [new Map([['x',1]]),new Date(),BigInt(1),undefined,NaN,new Set([1])]){
    const response=item();response.data.userData.extra=metadata;cache.set('nonjson',1,response,policy,1);
    assert.equal(cache.get('nonjson',policy,1),undefined);
 }
 assert.equal(cache.get('large',policy,1),undefined);assert.ok(cache.get('one',policy,1));
 assert.equal(cache.bytes,size('one',value));
});

test('expires on reads, trims reduced limits, clears only selected owners and releases bytes',()=>{
 const cache=new SearchCache(),value=item(),policy=searchCachePolicy({ttlMs:100,maxEntries:5,maxBytes:10000});
 cache.set('old',1,value,policy,0);cache.set('new',2,value,policy,50);
 assert.equal(cache.get('old',policy,100),undefined);assert.equal(cache.bytes,size('new',value));
 cache.set('another',1,value,policy,100);cache.clearOwner(1);
 assert.equal(cache.get('another',policy,101),undefined);assert.ok(cache.get('new',policy,101));
 assert.equal(cache.get('new',{...policy,maxBytes:1},102),undefined);assert.equal(cache.bytes,0);
 cache.set('new',2,value,policy,103);cache.clear();assert.equal(cache.bytes,0);
});

test('cache parses isolated copies and strips only requester metadata without mutating input',()=>{
 const cache=new SearchCache(),policy=searchCachePolicy({ttlMs:1000}), value=item();
 cache.set('key',1,value,policy,0);
 const first=cache.get('key',policy,1);
 first.data.userData.custom='modified';first.data.info.title='changed';
 const second=cache.get('key',policy,2);
 assert.equal(second.data.info.title,'small');assert.equal(second.data.userData.custom,'retained');
 assert.equal(second.data.userData.requester,undefined);assert.equal(value.data.userData.requester,'private');
});

test('byte limits are validated and default to 16 MiB',()=>{
 assert.equal(searchCachePolicy({ttlMs:1}).maxBytes,16777216);
 for(const maxBytes of [0,-1,1.5,NaN,Infinity,null,134217729])assert.throws(()=>searchCachePolicy({ttlMs:1,maxBytes}),TypeError);
});
