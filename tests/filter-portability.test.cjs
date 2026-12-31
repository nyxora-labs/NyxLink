const test=require('node:test'),assert=require('node:assert/strict');
const {readPortableFilterState:read,samePortableFilters:same,hasPortableModulation}=require('../dist/src/backends/FilterPortability.js');

test('shared default parameters compare across the released wire representations',()=>{
 const local=read({karaoke:{level:.65,filterBand:1234.123},distortion:{sinScale:.75,offset:.15}});
 const ll=read({karaoke:{level:Math.fround(.65),monoLevel:1,filterBand:Math.fround(1234.123),filterWidth:100},
  distortion:{sinOffset:0,sinScale:.75,cosOffset:0,cosScale:1,tanOffset:0,tanScale:1,offset:Math.fround(.15),scale:1},pluginFilters:{}},false,true);
 const nl=read({filters:{karaoke:{level:.65,filterBand:1234.123},distortion:{sinScale:.75,offset:.15}}},true);
 assert.ok(local&&ll&&nl);
 assert.equal(same(local,ll),true);assert.equal(same(local,nl),true);
 assert.equal(hasPortableModulation(local),false);
});
test('missing tremolo/vibrato defaults are never inferred between backends',()=>{
 for(const key of ['tremolo','vibrato']){
   assert.equal(read({[key]:{frequency:2}}),undefined);
   assert.equal(read({[key]:{depth:.5}}),undefined);
   assert.equal(read({[key]:{}}),undefined);
   const explicit=read({[key]:{frequency:2,depth:.5}});
   assert.ok(explicit);assert.equal(hasPortableModulation(explicit),true);
   assert.equal(same(explicit,read({[key]:{frequency:2,depth:.25}})),false);
 }
});
test('portable numeric rules reject extra state, invalid boundaries and different algorithms',()=>{
 for(const payload of [
   {rotation:{rotationHz:-.2}},{rotation:{rotationHz:.002}},{rotation:{rotationHz:11}},
   {karaoke:{level:1.1}},{karaoke:{filterBand:0}},{karaoke:{filterWidth:0}},
   {distortion:{sinScale:5}},{distortion:{tanOffset:Infinity}},
   {tremolo:{frequency:15,depth:.5}},{vibrato:{frequency:3,depth:1.5}},
   {tremolo:{frequency:2,depth:.5,transition:{durationMs:0}}},
   {rotation:{rotationHz:.2,_disabled:true}},
   {lowPass:{smoothing:20}},{timescale:{speed:1}},{volume:1},
 ]) assert.equal(read(payload),undefined,JSON.stringify(payload));
});
test('Lavalink float boundaries are admitted only for the released wire representation',()=>{
 const before=read({tremolo:{frequency:.01,depth:.01},rotation:{rotationHz:.01}});
 const rounded={tremolo:{frequency:Math.fround(.01),depth:Math.fround(.01)},rotation:{rotationHz:Math.fround(.01)}};
 assert.ok(before);assert.equal(read(rounded),undefined);
 assert.equal(same(before,read(rounded,false,true)),true);
});
test('filter presence and every normalized parameter are part of the confirmation',()=>{
 const a=read({distortion:{offset:.1},karaoke:{level:.5},rotation:{rotationHz:.2}});
 assert.equal(same(a,read({distortion:{offset:.1},karaoke:{level:.5}})),false);
 assert.equal(same(a,read({distortion:{offset:.1,scale:.9},karaoke:{level:.5},rotation:{rotationHz:.2}})),false);
 assert.equal(same(a,read({distortion:{offset:.1},karaoke:{level:.5,filterWidth:101},rotation:{rotationHz:.2}})),false);
});
