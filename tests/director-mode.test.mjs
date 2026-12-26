import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {directorMode,reviewRanges,assertReviewed,checkRender} from '../src/director-mode.mjs';
import {mkdtempSync,rmSync,statSync,linkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';

function scratch(t) {
  const dir=mkdtempSync(resolve(tmpdir(),'director-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return name=>resolve(dir,name);
}
test('hard links and path aliases cannot bypass review',t=>{
  const path=scratch(t), file=path('a.mp4');
  writeFileSync(file,'test',{flag:'wx'});
  linkSync(file,path('b.mp4'));
  for(const alias of [path('b.mp4'),file.replace('a.mp4','./A.mp4')])
    assert.equal(reviewRanges([{...range,file,review:'clear'},{...range,file:alias}]).allowed.length,0);
});
test('post-timing guard rejects overshoot and unmuted shots',()=>{
  const approved=[{...range,id:file.toLowerCase(),review:'clear'}];
  assertReviewed([{...range,volume:0}],approved);
  assert.throws(()=>assertReviewed([{...range,out:6.001,volume:0}],approved));
  assert.throws(()=>assertReviewed([{...range,volume:1}],approved));
});
test('duplicate output refused',async()=>assert.rejects(directorMode({...args,alternates:[{variant:'story',output:args.output}]}),/distinct/));
const fixture=process.env.DIRECTOR_FIXTURE;
test('render story and two alternatives from reviewed moving footage',{skip:!fixture},async t=>{
  const path=scratch(t),file=resolve(fixture);
  const ranges=['ending','opening','build','climax'].map((role,i)=>({file,in:i*2,out:i*2+2,role,review:'clear'}));
  const input={ranges,seconds:4,variant:'story',render:true,output:path('story.mp4'),
    alternates:['chronological','quality'].map(variant=>({variant,output:path(variant+'.mp4')}))};
  const r=await directorMode(input);
  assert.ok(r.ok,JSON.stringify(r.result));
  assert.deepEqual(r.job.shots.map(s=>s.in),[2,4,6,0]);
  assert.equal(r.result.results.length,3);
  for(const item of r.result.results){
    assert.ok(statSync(item.output).size>0);
    assert.ok(item.quality.decoded && item.quality.durationOk && item.quality.peakDb<=-90);
    assert.deepEqual([...item.quality.black,...item.quality.freeze],[]);
    assert.ok(item.shots.every(s=>s.volume===0 && ranges.some(x=>x.in<=s.in && x.out>=s.out)));
  }
  await assert.rejects(directorMode(input),/already exists/);
  await assert.rejects(directorMode({...input,render:false,soundtrack:{file,confirmed:true,rightsReference:'test'}}),/audio-only/);
});
test('QC flags black, freeze, duration mismatch and unexpected audio',{skip:!fixture},async t=>{
  const file=scratch(t)('black.mp4');
  execFileSync('ffmpeg',['-n','-v','error','-f','lavfi','-i','color=black:s=160x90:d=2','-f','lavfi','-i','sine=d=2',file]);
  const q=await checkRender(file,4);
  assert.ok(!q.ok && !q.durationOk && !q.audioOk && q.black.length && q.freeze.length,JSON.stringify(q));
});
const file=resolve('private.mp4'), range={file,in:0,out:6};
const args={output:resolve('new.mp4'),seconds:5,ranges:[range]};
test('no implicit privacy clearance',async()=>assert.equal((await directorMode(args)).code,'NEED_REVIEWED_FOOTAGE'));
test('overlapping private intervals veto a wider approval',()=>assert.equal(reviewRanges([{...range,review:'clear'},{...range,in:4,review:'person'}]).allowed.length,0));
test('adjacent intervals are distinct',()=>assert.equal(reviewRanges([{...range,review:'clear'},{...range,in:6,out:8}]).allowed.length,1));
test('unconfirmed soundtrack refused',async()=>assert.rejects(directorMode({...args,soundtrack:{file,confirmed:false}})));
test('reversed interval refused',()=>assert.throws(()=>reviewRanges([{...range,in:7}])));
