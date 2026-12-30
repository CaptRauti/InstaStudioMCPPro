import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lookSchema,selectLook} from '../src/scratch-lut.mjs';
import {EMPTY_FILTER} from '../src/filters.mjs';
const ids=[randomUUID(),randomUUID()];
import {batchGrade} from '../src/scratch-effects.mjs';
const look={ids,id:'X',version:'1',opacity:0};
const copy={ids:[ids[0]],from:ids[1]};
test('donor selection stays independent of order and catalog',()=>{
  const {clips,docs}=fixture(); clips.reverse();
  const r=selectLook({clips},docs,[],lookSchema.parse(copy));
  assert.equal(r.report.from,ids[1]);assert.deepEqual(r.requests,[{id:ids[0],lut:{from:ids[1]}}]);
});
test('copy has no implicit overrides',()=>{
  for(const patch of [{opacity:0},{id:'a'},{version:'1'},look])assert.equal(lookSchema.safeParse({...copy,...patch}).success,false);
});
test('copy rejects self, missing, empty and conflicting donors',()=>{
  const {clips,docs}=fixture();
  for(const from of [ids[0],randomUUID()])assert.throws(()=>selectLook({clips},docs,[],{...copy,from}),/donor/);
  for(const id of ids)assert.throws(()=>selectLook({clips},docs,[{id,lut:{clear:true}}],copy),/Overlapping/);
  clips[1].effect_filter={...EMPTY_FILTER};assert.throws(()=>selectLook({clips},docs,[],copy),/donor/);
});
test('copy checks donor layers and opacity',()=>{
  const {clips,docs}=fixture();clips[1].effect_filter.externfilterOpacity=101;
  assert.throws(()=>selectLook({clips},docs,[],copy));clips[1].effect_filter.externfilterOpacity=0;
  docs[1].projects[0].clip.media_process.enableLut=true;assert.throws(()=>selectLook({clips},docs,[],copy),/neutral/);
});
function grading(){
  const clips=ids.map((id,i)=>({id,media_process:{enableColorAdjust:!!i,supportColorAdjust:true,
    colorAdjustCommonMin:-100,colorAdjustCommonMax:100,colorAdjustDefinitionMin:0,
    colorAdjustExposure:i?90:-30,colorAdjustDefinition:3,colorAdjustWarmth:i}}));
  return {clips,run:(input,requests=[])=>batchGrade({enableEffects:true},{clips},requests,input)};
}
const relative={ids,delta:{colorAdjustExposure:10}};
const transfer={ids:[ids[0]],from:ids[1],fields:['colorAdjustExposure']};
test('relative grade keeps existing differences and includes exact maximum',()=>{
  const {clips,run}=grading(); const report=run(relative);
  assert.deepEqual(clips.map(c=>c.media_process.colorAdjustExposure),[-20,100]);
  assert.equal(report[0].changes.length,2); assert.equal(report[1].changes[0].before,90);
});
test('transfer enables target, preserves other sliders and donor',()=>{
  const {clips,run}=grading(), donor=structuredClone(clips[1]); run(transfer);
  assert.deepEqual(clips[1],donor);assert.equal(clips[0].media_process.colorAdjustWarmth,0);
  assert.equal(clips[0].media_process.enableColorAdjust,true);assert.equal(clips[0].media_process.colorAdjustExposure,90);
});
for(const [reason,patch] of Object.entries({overflow:{colorAdjustCommonMax:99},unsupported:{supportColorAdjust:false},missing:{colorAdjustExposure:undefined},invalid:{colorAdjustExposure:-101}}))
  test(`batch grade atomic on second target: ${reason}`,()=>{
    const {clips,run}=grading(); Object.assign(clips[1].media_process,patch);const old=structuredClone(clips);
    assert.throws(()=>run(relative));assert.deepEqual(clips,old);
  });
test('definition minimum respected',()=>assert.throws(()=>grading().run({ids,delta:{colorAdjustDefinition:-4}}),/bounds/));
test('ambiguous and malformed colour edits rejected',()=>{
  for(const input of [{...relative,ids:[ids[0],ids[0]]},{...relative,ids:[randomUUID()]},{...transfer,ids},
    {...transfer,fields:[...transfer.fields,...transfer.fields]},{...transfer,delta:relative.delta},{ids,delta:{}},
    {ids,delta:{colorAdjustExposure:0}},{ids,delta:{colorAdjustExposure:0.1}},{ids,delta:{colorAdjustCommonMax:1}}])
    assert.throws(()=>grading().run(input));
});
test('no disabled donors or overlapping explicit grade',()=>{
  for(const id of ids) assert.throws(()=>grading().run(transfer,[{id,grade:{enabled:true}}]),/Overlapping/);
  const {clips,run}=grading();clips[1].media_process.enableColorAdjust=false;assert.throws(()=>run(transfer),/donor/);
});
function fixture(){
  const clips=ids.map(id=>({id,url:id,media_process:{enableLut:false},effect_filter:{...EMPTY_FILTER}}));
  const docs=clips.map(c=>({id:c.url,projects:[{clip:structuredClone(c)}]}));
  Object.assign(clips[1].effect_filter,{externfilterId:'old',externfilterResourcePath:'old.cube.binary'});
  return {clips,docs,run:(opts={},requests=[])=>selectLook({clips},docs,requests,lookSchema.parse({...look,...opts}))};
}
test('look defaults to reject, including at zero opacity',()=>assert.throws(()=>fixture().run(),/Existing look/));
test('preserve distinguishes existing look and does not mutate clips',()=>{
 const {run,clips}=fixture(),before=structuredClone(clips);
 const result=run({existing:'preserve',ids:[...ids].reverse()});
 assert.deepEqual(result.report,{existing:'preserve',applied:[ids[0]],preserved:[ids[1]]});
 assert.deepEqual(result.requests,[{id:ids[0],lut:{id:'X',version:'1',opacity:0}}]);assert.deepEqual(clips,before);
});
test('replace applies to retained selection alongside audio',()=>{
 const audio={id:ids[0],audio:{volume:40}};
 const r=fixture().run({existing:'replace'},[audio]);assert.deepEqual(r.report.applied,ids);assert.equal(r.requests[0],audio);
});
test('reject missing, duplicate, protected-only and overlapping targets',()=>{
 const {run}=fixture();assert.throws(()=>run({ids:[randomUUID()]}),/not retained/);
 assert.throws(()=>run({ids:[ids[0],ids[0]]}),/Duplicate/);
 assert.throws(()=>run({ids:[ids[1]],existing:'preserve'}),/protected/);
 assert.throws(()=>run({},[{id:ids[1],lut:{clear:true}}]),/Overlapping/);
});
for(const key of ['timeline','sidecar','filter','missing'])test(`reject possible duplicate grade: ${key}`,()=>{
 const {run,docs,clips}=fixture(),side=docs[0].projects[0].clip;
 if(key==='timeline')clips[0].media_process.enableLut=true;
 if(key==='sidecar')side.media_process.enableLut=true;
 if(key==='filter')side.effect_filter.externfilterName='Look';
 if(key==='missing')docs.shift();
 assert.throws(()=>run({existing:'replace'}),/neutral/);
});
test('look schema rejects invalid selectors and implicit overwrite',()=>{
 for(const o of [{ids:[]},{ids:['1']},{existing:true},{version:1},{opacity:101},{path:'external'}])assert.equal(lookSchema.safeParse({...look,...o}).success,false);
});
