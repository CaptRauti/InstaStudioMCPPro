import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, copyFile, writeFile, rm, readFile, readdir, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runExport, waitForExportResult } from '../src/ui.mjs';
import { prepareFinalization, watchFinalSource } from '../src/exact-export.mjs';
import { probeMedia } from '../src/export-verify.mjs';

const opts = { windowsHide:true, stdio:'pipe', timeout:120000 };
const ff = (...args) => execFileSync('ffmpeg',['-nostdin','-v','error','-n',...args],opts);
async function digest(file) {
  const h = createHash('sha256');
  for await (const data of createReadStream(file)) h.update(data);
  return h.digest('hex');
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'r5-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const name = 'Studio.mp4', file = join(dir,name), output = join(dir,'final.mp4');
  const watch = () => watchFinalSource(dir,name,output);
  const finish = (observe,plan,extra={}) => waitForExportResult({watchDir:dir,dialogDir:dir,
    before:new Map(), log:[], verify:true, promised:{Rahmen:'30.00',Kodierung:'H.264'},
    timeoutMs:5000,pollMs:5,stableFor:2,minBytes:1,observe,plan,...extra});
  return {dir,name,file,output,watch,finish};
}

test('invalid opt-ins rejected before any GUI action', async t => {
  const {file,output} = await fixture(t);
  const finalize = {output,frames:60};
  await assert.rejects(runExport({finalize}), /verify=true/);
  await assert.rejects(runExport({stage:'dialog',verify:true,finalize}), /stage=full/);
  for (const bad of [{file},{frames:0},{frames:31.5},{frames:undefined},{output:'relative.mp4'},{music:'song.mp3'}])
    await assert.rejects(prepareFinalization({...finalize,...bad},'full',true));
  await writeFile(output,'keep');
  await assert.rejects(prepareFinalization(finalize,'full',true), /already exists/);
  assert.equal(await readFile(output,'utf8'),'keep');
});

test('reject missing or unsafe names, aliases, existing files and competing writes', async t => {
  const {dir,name,file,output,watch} = await fixture(t);
  for (const bad of [null,'','../other.mp4','clip…mp4','wrong.mov'])
    await assert.rejects(watchFinalSource(dir,bad,output), /unambiguous/);
  await assert.rejects(watchFinalSource(dir,name,file), /must differ/);
  const observe = await watch();
  assert.deepEqual(observe(),[]);
  await writeFile(file,'new');
  assert.equal(observe()[0].file,file);
  await assert.rejects(watch(), /already exists/);
  await writeFile(join(dir,'other.mov'),'other');
  assert.throws(observe,/Ambiguous/);
});

test('a candidate cannot be replaced or disappear between polls', async t => {
  const {dir,file,watch} = await fixture(t);
  const observe = await watch();
  await writeFile(file,'123'); observe();
  await rename(file,join(dir,'saved.bin'));
  assert.throws(observe,/disappeared/);
  await writeFile(file,'123');
  assert.throws(observe,/replaced/);
});

function media(t, fn) {
  for (const bin of ['ffmpeg','ffprobe']) {
    try { execFileSync(bin,['-version'],opts); }
    catch(e) { if (e.code==='ENOENT') return t.skip(`${bin} unavailable`); throw e; }
  }
  return fn();
}
function makeVideo(file,color='white') {
  ff('-f','lavfi','-i',`color=${color}:size=128x128:rate=30:duration=2`,
    '-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=2','-c:v','libx264','-bf','0','-c:a','aac',file);
}

test('a matching exporter crash preserves the partial file and prevents finalization',async t=>{
  const {file,output,finish}=await fixture(t);
  await writeFile(file,Buffer.alloc(1024));
  const crash={pid:123,module:'test.dll',exception:'c0000409'};
  const r=await finish(null,{output,frames:60},{crashCheck:()=>crash});
  assert.equal(r.code,'EXPORTER_CRASH');
  assert.equal(r.crash,crash);
  assert.equal(r.ok,false);
  assert.ok(existsSync(file)&&!existsSync(output));
});

test('a permanently unreadable container times out without success or publication',async t=>{
  const {file,output,finish}=await fixture(t);
  await writeFile(file,Buffer.alloc(1024));
  const r=await finish(null,{output,frames:60},{timeoutMs:1000});
  assert.equal(r.code,'EXPORT_UNREADABLE');
  assert.equal(r.ok,false);
  assert.equal(r.log.some(e=>e.step==='done'),false);
  assert.equal(existsSync(output),false);
});

test('stable partial MP4 is not a finished verified export',async t => {
  const {dir,file,finish}=await fixture(t);
  const ready=join(dir,'ready.mp4');
  makeVideo(ready);
  const bytes=await readFile(ready);
  await rm(ready);
  await writeFile(file,bytes.subarray(0,128));
  const log=[];
  const timer=setInterval(()=>{
    if(log.some(e=>e.step==='waiting-for-container')) {
      clearInterval(timer);
      writeFileSync(file,bytes);
    }
  },10);
  t.after(()=>clearInterval(timer));
  const result=await finish(null,null,{log});
  assert.equal(result.ok,true);
  assert.equal(result.size,bytes.length);
});

test('normal export stays opt-out; no second file',async t => {
  const {dir,file,finish} = await fixture(t);
  await writeFile(file,'fixture');
  const result = await finish(null,null,{verify:false});
  assert.equal(result.ok,true); assert.equal(result.file,file); assert.equal(result.finalize,undefined);
  assert.deepEqual(await readdir(dir),['Studio.mp4']);
});

for (const mode of ['wrong codec promise','black frames','wrong length','short WAV','exact WAV']) {
  test(mode, t => media(t,async () => {
    const {dir,file,output,watch,finish} = await fixture(t);
    const music = mode.endsWith('WAV') ? join(dir,'mix.wav') : undefined;
    if (music) ff('-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=2',music);
    const plan = await prepareFinalization({output,frames:mode==='wrong length'?58:60,music},'full',true);
    if (mode==='short WAV') {
      await rename(music,join(dir,'long.wav'));
      ff('-f','lavfi','-i','sine=duration=1',music);
      await assert.rejects(prepareFinalization(plan,'full',true), /Music too short/);
    }
    const observe = await watch();
    makeVideo(file,mode==='black frames'?'black':'white');
    const original = await digest(file);
    const result = await finish(observe,plan,mode==='wrong codec promise'?{promised:{Kodierung:'H.265'}}:{});
    assert.equal(result.file,file); assert.equal(await digest(file),original);
    if (mode==='exact WAV') {
      assert.equal(result.ok,true,result.error); assert.equal(result.finalize.musicReplaced,true);
      assert.equal(result.finalize.removedFrames,0); assert.equal(probeMedia(output).frames,60);
      const audio = ff('-i',output,'-map','0:a','-f','s16le','-');
      assert.ok(audio.some(b => b !== 0),'expected tone instead of silence');
    } else {
      assert.equal(result.ok,false); assert.equal(result.finalize.ok,false);
      assert.match(result.error,mode==='wrong length'?/target length/:mode==='short WAV'?/Music too short/:/verification failed/);
      assert.equal(existsSync(output),false);
    }
    assert.ok(!(await readdir(dir)).some(n=>n.startsWith('.export-')));
  }));
}

test('a late competing video aborts publication after encoding', t => media(t,async () => {
  const {dir,file,output,watch,finish} = await fixture(t);
  const observe = await watch();
  makeVideo(file);
  const guarded = () => {
    if (readdirSync(dir).some(n => n.startsWith('.export-'))) {
      writeFileSync(join(dir,'late.mov'),'competing export',{flag:'wx'});
    }
    return observe();
  };
  const result = await finish(guarded,{output,frames:60});
  assert.equal(result.ok,false); assert.match(result.error,/Ambiguous/);
  assert.equal(existsSync(output),false); assert.equal(existsSync(file),true);
}));

if (process.env.R5_COAST_COPY_SOURCE) test('FXCoastMix: finish only a fresh scratch copy',async t => {
  const {file,output,watch,finish} = await fixture(t);
  const plan = await prepareFinalization({output,frames:900},'full',true);
  const observe = await watch();
  const source = process.env.R5_COAST_COPY_SOURCE;
  const original = await digest(source);
  await copyFile(source,file);
  const result = await finish(observe,plan,{minBytes:65536,stableFor:5});
  t.diagnostic(JSON.stringify({verify:result.verify,coverage:result.coverage,finalize:result.finalize}));
  assert.equal(result.ok,true,result.error);
  assert.equal(result.file,file); assert.equal(result.finalize.file,output);
  assert.equal(result.finalize.removedFrames,1); assert.equal(result.finalize.musicReplaced,false);
  assert.equal(await digest(file),original); assert.equal(await digest(source),original);
  const info = probeMedia(output);
  assert.equal(info.frames,900); assert.equal(info.duration,30); assert.equal(info.hasAudio,true);
  t.diagnostic(`Original and copy unchanged: ${original}; output ${info.frames} frames, ${info.duration}s`);
});
