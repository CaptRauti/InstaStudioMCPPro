import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {safeCopy} from '../src/safe-export.mjs';
import {checkOutput,planCopy,checkCopy} from '../src/safe-stage.mjs';
const write=(f,v)=>fs.writeFileSync(f,JSON.stringify(v));
const read=f=>JSON.parse(fs.readFileSync(f));
function fixture(t) {
  const base=fs.mkdtempSync(join(tmpdir(),'safe-stage-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true})); // only generated unit-test fixtures
  const root=join(base,'timeline'),projectName='Draft',src=join(root,projectName),registry=join(base,'rehearsal.json');
  fs.mkdirSync(src,{recursive:true});
  const id=randomUUID(),input=join(src,id+'.insproj'),audio=join(base,'audio.dat'),video=join(base,'video.dat');
  const row={name:projectName,projectPath:src.replaceAll('\\','/'),id};
  write(audio,1);write(video,2);write(registry,{extra:true,projects:[row]});
  write(input,{...row,id:id.toUpperCase(),aspectRatio:'16:9',fps:30,frames:120,markTrimIn:0,markTrimEnd:120,tracks:[{type:0,clips:[{url:video}]},{type:2,clips:[{url:audio,resourceId:'autocut_bgm:42'}]}]});
  write(join(src,'autocut_state.json'),{templateId:42});write(join(src,'project_album_info.data'),{album_tree:{nodes:[]}});
  const plan=opts=>planCopy({root,registry,projectName,templateId:42,copyName:'SafeRiver',files:[video],...opts},safeCopy);
  return {plan,root,base,src,input,registry,row,video};
}
test('append after complete readback; retain prior bytes and unknown registry fields',t=>{
  const {plan,registry,row}=fixture(t),before=fs.readFileSync(registry),p=plan();
  p.stage();assert.deepEqual(fs.readFileSync(registry),before);p.register();
  const saved=read(registry);assert.equal(saved.extra,true);assert.equal(saved.projects.length,2);assert.deepEqual(saved.projects[0],row);
  assert.equal(saved.projects[1].id,p.copy.id);checkCopy(p.file,p.copy,registry);
  const backups=fs.readdirSync(dirname(registry)).filter(f=>f.endsWith('.bak'));assert.equal(backups.length,1);assert.deepEqual(fs.readFileSync(join(dirname(registry),backups[0])),before);
});
test('reject mismatched source UUID and duplicate registration',t=>{
  const {plan,registry,input,row}=fixture(t);write(input,{...read(input),id:randomUUID()});assert.throws(()=>plan(),/identity/);
  write(registry,{projects:[row,{...row,name:'draft'}]});assert.throws(()=>plan(),/registration/);
});
test('reject alternate path, bad selection, invalid template or unsafe target',t=>{
  const {plan,root,registry,row}=fixture(t);
  assert.throws(()=>plan({files:[]}),/sources/);assert.throws(()=>plan({templateId:43}),/Template/);
  assert.throws(()=>plan({copyName:'../SafeRiver'}),/Safe/);assert.throws(()=>plan({projectName:'..'}),/Unsafe/);
  write(registry,{projects:[row,{name:'Other',id:randomUUID(),projectPath:join(root,'saferiver')}]});assert.throws(()=>plan(),/conflicts/);
});
test('hard-linked sidecar and linked directory fail before staging',t=>{
  const {plan,src,base,root}=fixture(t);fs.linkSync(join(src,'autocut_state.json'),join(base,'alias'));
  assert.throws(()=>plan(),/linked file/);
  const link=join(base,'redirect');fs.symlinkSync(root,link,'junction');assert.throws(()=>plan({root:link}),/linked directory/);
});
test('staging cannot reuse a directory created after preflight',t=>{
  const {plan,registry}=fixture(t),p=plan();fs.mkdirSync(dirname(p.file));assert.throws(()=>p.stage(),/EEXIST/);assert.equal(read(registry).projects.length,1);
});
test('sidecar or timeline damage blocks registration',t=>{
  const {plan,registry}=fixture(t),p=plan();p.stage();const f=join(dirname(p.file),'autocut_state.json');write(f,{});assert.throws(()=>p.register(),/Sidecar/);
  write(f,{templateId:42});write(p.file,{...read(p.file),id:randomUUID()});assert.throws(()=>p.register(),/changed: id/);assert.equal(read(registry).projects.length,1);
});
test('concurrent registry change never replaced',t=>{
  const {plan,registry}=fixture(t),p=plan();p.stage();write(registry,{projects:[],other:1});assert.throws(()=>p.register(),/Changed since read/);assert.equal(read(registry).other,1);
});
test('source change after staging leaves copy unregistered',t=>{
  const {plan,registry,input}=fixture(t),p=plan();p.stage();fs.appendFileSync(input,' ');assert.throws(()=>p.register(),/Source changed/);assert.equal(read(registry).projects.length,1);
});
test('output must be new, outside library and not redirected',t=>{
  const {base,root,src}=fixture(t);const target=join(base,'fresh.mp4');checkOutput(target,root);write(target,1);
  assert.throws(()=>checkOutput(target,root),/unused/);assert.throws(()=>checkOutput(join(src,'out.mp4'),root),/outside/);
  const link=join(base,'redirect');fs.symlinkSync(src,link,'junction');assert.throws(()=>checkOutput(join(link,'out.mp4'),root),/linked/);
  assert.throws(()=>checkOutput(join(base,'NUL.mp4'),root),/Unsafe/);
});
