import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildProcess, execFileSync } from 'node:child_process';
import { appendFileSync, truncateSync, renameSync, copyFileSync, utimesSync, statSync } from 'node:fs';
import { resourceReport, verifyOutput } from '../src/reliability.mjs';
import { audioBounds, boxOverrun, probeMedia } from '../src/export-verify.mjs';
import { waitForExportResult, waitForExport } from '../src/ui.mjs';
import { discoverMovie } from '../src/movie-resources.mjs';
import { confirmDestination, confirmNewVideo } from '../src/native-gate.mjs';

test('explicit destination: reject ambiguous or changed final OCR name', async t => {
  const dir = await folder(t);
  for (const n of [undefined, '', '../x.mp4', 'x…mp4', 'a...b.mp4', 'NUL.mp4', 'a:alt.mov', 'clip', 'clip.mp4 '])
    assert.throws(()=>confirmNewVideo(dir,n),{code:'FILENAME_UNCONFIRMED'});
  assert.throws(()=>confirmNewVideo(dir,'b.mp4','a.mp4'),{code:'FILENAME_UNCONFIRMED'});
  assert.throws(()=>confirmNewVideo(join(dir,'missing'),'a.mp4'),{code:'FILENAME_UNCONFIRMED'});
});

test('explicit destination: final check refuses late file and directory collisions', async t => {
  const dir = await folder(t);
  const file = confirmNewVideo(dir,'Reise (2).mp4','Reise (2).mp4');
  assert.equal(file,join(dir,'Reise (2).mp4'));
  await writeFile(file,'original');
  await mkdir(join(dir,'folder.mov'));
  for (const n of ['Reise (2).mp4','reise (2).MP4','folder.mov'])
    assert.throws(()=>confirmNewVideo(dir,n),{code:'OUTPUT_EXISTS'});
  assert.equal(await readFile(file,'utf8'),'original');
});

test('explicit destination: another video cannot stand in for the confirmed name', async t => {
  const watchDir = await folder(t), destination = confirmDestination(watchDir,watchDir);
  const expectedFile = confirmNewVideo(watchDir,'wanted.mp4');
  await writeFile(join(watchDir,'other.mp4'),Buffer.alloc(44));
  const result = await waitForExportResult({watchDir,destination,expectedFile,asked:watchDir,before:new Map(),log:[],timeoutMs:1000,pollMs:5});
  assert.equal(result.code,'DESTINATION_CHANGED');
});
import { link, mkdir } from 'node:fs/promises';

test('explicit destination: reject a replacement at the same path while polling', async t => {
  const watchDir = await folder(t), destination = confirmDestination(watchDir,watchDir);
  const file = confirmNewVideo(watchDir,'wanted.mp4');
  await writeFile(file,Buffer.alloc(44));
  let polls = 0;
  const observe = () => {
    if (++polls === 2) {
      const first = join(watchDir,'first.tmp');
      renameSync(file,first);
      copyFileSync(first,file);
    }
    return [{file,size:statSync(file).size}];
  };
  const r = await waitForExportResult({watchDir,destination,expectedFile:file,asked:watchDir,
    before:new Map(),observe,log:[],timeoutMs:1500,pollMs:5,stableFor:3,minBytes:65536});
  assert.equal(r.code,'DESTINATION_CHANGED');
  assert.equal(polls,2);
  assert.equal(r.file,undefined);
});

for (const kind of ['replaced directory','hard link','regular file']) {
  test(`explicit export destination after confirmation: ${kind}`, async t => {
    const root = await folder(t), watchDir = join(root,'output');
    await mkdir(watchDir);
    const destination = confirmDestination(watchDir,watchDir);
    const file = join(watchDir,'out.mp4');
    if (kind === 'replaced directory') {
      renameSync(watchDir,join(root,'original'));
      await mkdir(watchDir);
    }
    ff('-f','lavfi','-i','testsrc2=s=320x180:r=25:d=0.4','-c:v','mpeg4',file);
    if (kind === 'hard link') await link(file,join(root,'alias.mp4'));
    const r = await waitForExportResult({watchDir,asked:watchDir,destination,before:new Map(),
      log:[],timeoutMs:2000,pollMs:5,stableFor:2,minBytes:1,verify:false});
    if (kind === 'regular file') { assert.equal(r.ok,true); assert.equal(r.file,file); }
    else { assert.equal(r.ok,false); assert.equal(r.code,'DESTINATION_CHANGED'); assert.equal(r.file,undefined); }
  });
}

async function fragmentedClip(t) {
  const file = join(await folder(t), 'fragments.mp4');
  ff('-f','lavfi','-i','testsrc2=s=640x360:r=25:d=1','-c:v','mpeg4','-g','10','-q:v','3',
    '-movflags','+empty_moov+default_base_moof+frag_keyframe',file);
  const data = await readFile(file);
  let end = 0;
  while (end < data.length) {
    const size = data.readUInt32BE(end);
    assert.ok(size >= 8);
    const type = data.toString('ascii',end+4,end+8);
    end += size;
    if (type === 'mdat') break;
  }
  assert.ok(end >= 65536 && end < data.length);
  await writeFile(file,data.subarray(0,end));
  return {file,tail:data.subarray(end)};
}

// Mutate only this test's file at decoder handoff, after ffprobe. Use real
// FFmpeg and no timer: slow CI must hit the same race as a fast workstation.
function atDecode(t, file, mutate) {
  const spawn = ChildProcess.prototype.spawn;
  t.mock.method(ChildProcess.prototype, 'spawn', function(options) {
    if (options.file === 'ffmpeg' && options.args.includes(file)) mutate(options);
    return spawn.call(this, options);
  });
}
test('growing fragment invalidates decode even if all expected frames arrive', async t => {
  const {file,tail} = await fragmentedClip(t);
  atDecode(t,file,()=>appendFileSync(file,tail));
  const r = await waitForExport({file,verify:{frames:25},pollMs:10,timeoutMs:5000});
  assert.equal(r.code,'OUTPUT_CHANGED');
  assert.equal(r.verification.phase,'decode');
  assert.equal(r.size - r.sizeBefore,tail.length);
  assert.equal(r.verification.decodedFrames,undefined);
  t.mock.restoreAll();
  assert.equal((await verifyOutput({file,frames:25})).ok,true);
});
test('truncation during verification takes precedence over decoder failure', async t => {
  const {file} = await fragmentedClip(t);
  atDecode(t,file,()=>truncateSync(file,100));
  const r = await verifyOutput({file,frames:25});
  assert.equal(r.code,'OUTPUT_CHANGED');
  assert.equal(r.priorCode,'DECODE_FAILED');
  assert.equal(r.media,undefined);
});
test('disappearing output reports no current size and no stale verification', async t => {
  const {file} = await fragmentedClip(t);
  atDecode(t,file,()=>renameSync(file,file+'.moved'));
  const r = await waitForExport({file,verify:{frames:25},pollMs:10,timeoutMs:5000});
  assert.equal(r.code,'OUTPUT_CHANGED');
  assert.equal(r.size,null);
  assert.ok(r.sizeBefore >= 65536);
  assert.equal(r.verification.priorCode,'DECODE_FAILED');
});
test('same-sized replacement at decoder handoff invalidates the probe', async t => {
  const {file} = await fragmentedClip(t);
  atDecode(t,file,()=>{renameSync(file,file+'.old');copyFileSync(file+'.old',file);});
  assert.equal((await verifyOutput({file,frames:10})).code,'OUTPUT_CHANGED');
});
test('unchanged media keeps a real decoder failure distinct from file changes', async t => {
  const {file} = await fragmentedClip(t);
  atDecode(t,file,options=>options.args.push('-invalid_test_option'));
  assert.equal((await verifyOutput({file,frames:10})).code,'DECODE_FAILED');
});
for (const mutation of ['growth','replacement','disappearance']) {
  test(`GUI watcher discards stale coverage on ${mutation} during decode`,async t=>{
    const {file,tail}=await interrupted(t);
    await appendFile(file,tail);
    const time=new Date('2026-01-01T12:00:00Z');
    utimesSync(file,time,time);
    const size=statSync(file).size;
    atDecode(t,file,()=>{
      if(mutation==='growth') return appendFileSync(file,Buffer.from([0,0,0,8,102,114,101,101]));
      renameSync(file,file+'.old');
      if(mutation==='replacement') { copyFileSync(file+'.old',file);utimesSync(file,time,time); }
    });
    const r=await waitForExportResult({watchDir:join(file,'..'),before:new Map(),log:[],timeoutMs:5000,
      pollMs:5,stableFor:2,minBytes:65536,verify:true,promised:{Rahmen:'25.00'}});
    assert.equal(r.code,'OUTPUT_CHANGED');assert.equal(r.ok,false);
    assert.equal(r.sizeBefore,size);assert.equal(r.size,mutation==='disappearance'?null:mutation==='growth'?size+8:size);
    assert.equal(r.verify,null);assert.equal(r.coverage,undefined);
    assert.ok(!r.log.some(e=>e.step==='done'));
  });
}
test('clean fragment boundary is decodable but not evidence of completion', async t => {
  const {file} = await fragmentedClip(t);
  assert.equal(boxOverrun(file),null);
  assert.equal((await verifyOutput({file})).code,'EXPECTED_LENGTH_REQUIRED');
  for (const verify of [undefined,{}, {width:640}]) {
    const r = await waitForExport({file,verify,timeoutMs:2000,pollMs:10});
    assert.equal(r.code,'EXPECTED_LENGTH_REQUIRED');
  }
});
test('GUI watcher cannot confirm a fragment from size stability', async t => {
  const {file} = await fragmentedClip(t);
  const r = await waitForExportResult({watchDir:join(file,'..'),before:new Map(),log:[],timeoutMs:2000,pollMs:10,stableFor:2,minBytes:65536,verify:false});
  assert.equal(r.code,'EXPECTED_LENGTH_REQUIRED');
  assert.equal(r.file,file);
});
test('short fragment timeout preserves observed and expected length', async t => {
  const {file} = await fragmentedClip(t);
  const r = await waitForExport({file,verify:{frames:25,duration:1},timeoutMs:2000,pollMs:10});
  assert.equal(r.code,'OUTPUT_SHORT');
  assert.equal(r.expected.frames,25);
  assert.equal(r.verification.decodedFrames,10);
  assert.deepEqual(r.verification.failures,['duration','frames']);
});
test('fragment duration alone can establish a shortfall', async t => {
  const {file} = await fragmentedClip(t);
  const r = await waitForExport({file,verify:{duration:1},timeoutMs:2000,pollMs:10});
  assert.equal(r.code,'OUTPUT_SHORT');
  assert.deepEqual(r.verification.failures,['duration']);
});
test('a later fragment invalidates the cached short result', async t => {
  const {file,tail} = await fragmentedClip(t);
  const pending = waitForExport({file,verify:{frames:25},timeoutMs:8000,pollMs:10});
  await new Promise(resolve=>setTimeout(resolve,1200));
  await appendFile(file,tail);
  const r = await pending;
  assert.equal(r.ok,true);
  assert.equal(r.decodedFrames,25);
});
test('excess frames and wrong dimensions are not a pending shortfall', async t => {
  const {file} = await fragmentedClip(t);
  for (const verify of [{frames:9},{frames:25,width:320}]) {
    const r = await waitForExport({file,verify,timeoutMs:4000,pollMs:10});
    assert.equal(r.code,'OUTPUT_MISMATCH');
  }
});
test('a complete fragmented clip passes with duration and no frame target', async t => {
  const {file,tail} = await fragmentedClip(t);
  await appendFile(file,tail);
  const r = await waitForExport({file,verify:{duration:1},timeoutMs:5000,pollMs:10});
  assert.equal(r.ok,true);
  assert.equal(r.decodedFrames,25);
});

async function interrupted(t) {
  const file = join(await folder(t), 'interrupted.mp4');
  ff('-f','lavfi','-i','testsrc2=s=640x360:r=25:d=1','-c:v','mpeg4','-q:v','3','-movflags','+faststart',file);
  const data = await readFile(file);
  await writeFile(file,data.subarray(0,-8192));
  return { file, tail:data.subarray(-8192) };
}
test('faststart metadata can look complete while the final packet is missing', async t => {
  const {file} = await interrupted(t);
  assert.equal(probeMedia(file).frames,25);
  for (const decode of [true,false]) {
    const result = await verifyOutput({file,decode});
    assert.equal(result.code,'OUTPUT_TRUNCATED');
    assert.equal(result.truncation.box,'mdat');
    assert.equal(result.truncation.missingBytes,8192);
  }
});
test('both recovery modes retain a short file and report the missing extent', async t => {
  const {file} = await interrupted(t);
  const original = await readFile(file);
  for (const verify of [undefined,{}]) {
    const r = await waitForExport({file,verify,timeoutMs:400,pollMs:10});
    assert.equal(r.code,'OUTPUT_TRUNCATED');
    assert.equal(r.truncation.missingBytes,8192);
  }
  assert.deepEqual(await readFile(file),original);
});
test('recovery waits through a pause and verifies the finished video', async t => {
  const {file,tail} = await interrupted(t);
  const pending = waitForExport({file,verify:{frames:25},timeoutMs:8000,pollMs:10});
  await new Promise(resolve=>setTimeout(resolve,300));
  await appendFile(file,tail);
  const result = await pending;
  assert.equal(result.ok,true);
  assert.equal(result.decodedFrames,25);
});
test('GUI result watcher also blocks short mdat even without settings verification', async t => {
  const {file} = await interrupted(t);
  const r = await waitForExportResult({watchDir:join(file,'..'),before:new Map(),log:[],timeoutMs:500,pollMs:10,stableFor:2,minBytes:65536,verify:false});
  assert.equal(r.code,'OUTPUT_TRUNCATED');
  assert.equal(r.log.filter(e=>e.step==='waiting-for-container' && e.truncation?.missingBytes===8192).length,1);
});
test('extended box sizes use 64-bit arithmetic and remain JSON-safe', async t => {
  const file = join(await folder(t),'large.mp4');
  const b = Buffer.from('000000106674797069736f6d00000000000000016d646174ffffffffffffffff','hex');
  await writeFile(file,b);
  assert.deepEqual(JSON.parse(JSON.stringify(boxOverrun(file))),{box:'mdat',offset:16,missingBytes:String(2n**64n-1n-16n)});
  b.writeBigUInt64BE(16n,24);
  await writeFile(file,b);
  assert.equal(boxOverrun(file),null);
});
test('open-ended media data and unrelated formats are not flagged as truncated', async t => {
  const file = join(await folder(t),'open.mp4');
  for (const data of [Buffer.from('000000106674797069736f6d00000000000000006d646174','hex'),Buffer.from('RIFFxxxxAVI LIST')]) {
    await writeFile(file,data);
    assert.equal(boxOverrun(file),null);
  }
});

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'MCP test ü '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const ff = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-n', ...args], { windowsHide: true });
test('standalone recovery rejects stable stubs and unreadable containers', async t => {
  const file = join(await folder(t), 'stub.mp4');
  await writeFile(file, Buffer.alloc(44));
  assert.equal((await waitForExport({file,timeoutMs:200,pollMs:5})).code,'OUTPUT_TOO_SMALL');
  await writeFile(file, Buffer.alloc(80000));
  assert.equal((await waitForExport({file,timeoutMs:800,pollMs:20})).code,'EXPORT_UNREADABLE');
});
test('directory recovery ignores stale output and refuses concurrent candidates', async t => {
  const outDir = await folder(t);
  await writeFile(join(outDir,'old.mp4'),Buffer.alloc(44));
  assert.equal((await waitForExport({outDir,timeoutMs:150,pollMs:5})).code,'NO_OUTPUT');
  const watched = waitForExport({outDir,timeoutMs:1500,pollMs:50});
  await Promise.all(['a.mp4','b.mov'].map(name=>writeFile(join(outDir,name),Buffer.alloc(44))));
  assert.equal((await watched).code,'AMBIGUOUS_OUTPUT');
});
for (const mode of ['match','mismatch','failure','explicit']) {
  test(`second recovery candidate during decode: ${mode}`,async t=>{
    const {file,tail}=await fragmentedClip(t);
    await appendFile(file,tail);
    const outDir=join(file,'..'), second=join(outDir,'second.mov');
    atDecode(t,file,options=>{
      copyFileSync(file,second);
      if(mode==='failure') options.args.push('-invalid_test_option');
    });
    const args={timeoutMs:5000,pollMs:10,verify:{frames:mode==='mismatch'?24:25}};
    if(mode==='explicit') {
      const r=await waitForExport({...args,file});
      assert.equal(r.decodedFrames,25);assert.equal(r.ok,true);
    } else {
      renameSync(file,file+'.part');
      const pending=waitForExport({...args,outDir});
      renameSync(file+'.part',file);
      const r=await pending;
      assert.equal(r.code,'AMBIGUOUS_OUTPUT');assert.equal(r.verification,undefined);
      assert.equal(r.media,undefined);assert.equal(r.ok,false);
    }
    assert.ok(statSync(second).size>65536);
  });
}
test('explicit recovery returns probed metadata without claiming decode', async t => {
  const file = join(await folder(t),'valid.mp4');
  ff('-f','lavfi','-i','testsrc2=s=640x360:r=25:d=1','-c:v','mpeg4','-q:v','3',file);
  const r = await waitForExport({file,timeoutMs:5000,pollMs:10});
  assert.equal(r.ok,true);
  assert.equal(r.media.width,640);
  assert.equal(r.decoded,false);
});
test('strict recovery decodes and rejects a different expected timeline', async t => {
  const file = join(await folder(t),'valid.mp4');
  ff('-f','lavfi','-i','testsrc2=s=640x360:r=25:d=1','-c:v','mpeg4','-q:v','3',file);
  const check = verify => waitForExport({file,timeoutMs:5000,pollMs:10,verify});
  const good = await check({});
  assert.equal(good.decoded,true);
  assert.equal(good.decodedFrames,25);
  const bad = await check({frames:26,requireAudio:true});
  assert.equal(bad.ok,false);
  assert.equal(bad.code,'OUTPUT_MISMATCH');
  assert.deepEqual(bad.verification.failures,['audio','frames']);
});
test('stream boundary deltas account for offsets and refuse missing timing', () => {
  const video = {start_time:'-0.125',duration:'2'};
  assert.deepEqual(audioBounds(video,{start_time:0,duration:1.75}),{startDeltaMs:125,endDeltaMs:-125});
  for (const duration of [null,'','N/A',0,undefined]) assert.equal(audioBounds(video,{start_time:0,duration}),null);
});
test('reject a decodable audio stream ending early only when bounds requested', async t => {
  const file = join(await folder(t),'short-audio.mp4');
  ff('-f','lavfi','-i','testsrc2=s=320x180:r=25:d=1','-f','lavfi','-i','sine=duration=0.5','-c:v','mpeg4','-c:a','aac',file);
  assert.equal((await verifyOutput({file,requireAudio:true})).ok,true);
  const r = await verifyOutput({file,maxAudioDeltaMs:50});
  assert.deepEqual(r.failures,['audioEnd']);
  assert.equal(r.decodedFrames,25);
});
test('export check: decode video plus audio and compare exact frames', async t => {
  const file = join(await folder(t), 'test.mp4');
  ff('-f','lavfi','-i','testsrc2=s=320x180:r=25:d=1','-f','lavfi','-i','sine=duration=1','-c:v','mpeg4','-c:a','aac',file);
  const r = await verifyOutput({ file, width:320, height:180, fps:25, frames:25, duration:1, requireAudio:true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.decodedFrames,25);
  assert.deepEqual((await verifyOutput({ file, frames:26, width:640, decode:false })).failures,['width','frames']);
});
test('reject missing, damaged, audio-only and silent exports when audio required', async t => {
  const dir = await folder(t);
  const file = join(dir,'test.mp4');
  assert.equal((await verifyOutput({file})).code,'NO_OUTPUT');
  await writeFile(file,'invalid');
  assert.equal((await verifyOutput({file})).code,'UNREADABLE_VIDEO');
  const audio = join(dir,'a.m4a');
  ff('-f','lavfi','-i','sine=duration=1',audio);
  assert.equal((await verifyOutput({file:audio})).ok,false);
  const silent = join(dir,'silent.mp4');
  ff('-f','lavfi','-i','testsrc2=s=320x180:r=25:d=1','-c:v','mpeg4',silent);
  assert.deepEqual((await verifyOutput({file:silent,requireAudio:true})).failures,['audio']);
  assert.deepEqual((await verifyOutput({file:silent,maxAudioDeltaMs:100})).failures,['audioBoundsUnavailable']);
});
test('resource report distinguishes missing, ambiguous and empty models', async t => {
  const root = await folder(t);
  await writeFile(join(root,'model.prototxt'),'x');
  await writeFile(join(root,'model.caffemodel'),'');
  const found = await discoverMovie({root,models:root});
  assert.equal(found.models.length,0);
  found.template = ['a','b'];
  assert.deepEqual(resourceReport(found).map(r=>r.status),['ambiguous','missing','missing','missing']);
});
test('watcher detects a crash even before any output',async t=>{
  const r=await waitForExportResult({watchDir:await folder(t),before:new Map(),log:[],timeoutMs:100,pollMs:5,stableFor:2,minBytes:1,verify:true,crashCheck:()=>({module:'test'})});
  assert.equal(r.code,'EXPORTER_CRASH');
});
test('empty folder returns an actionable timeout',async t=>{
  const r=await waitForExportResult({watchDir:await folder(t),before:new Map(),log:[],timeoutMs:80,pollMs:5,stableFor:2,minBytes:1,verify:true});
  assert.equal(r.code,'NO_OUTPUT');
});
test('watcher ignores unchanged files and catches same-size replacements',async t=>{
  const watchDir = await folder(t);
  const file = join(watchDir,'out.mp4');
  await writeFile(file,'stub');
  const result = await waitForExportResult({watchDir,before:new Map([['out.mp4',{size:4,stamp:0}]]),log:[],timeoutMs:1000,pollMs:5,stableFor:2,minBytes:1,verify:false});
  assert.equal(result.file,file);
});
test('both unsupported gRPC video types are blocked via stdio',()=>{
  for(const exportType of [9,10]) {
    const reply = JSON.parse(execFileSync(process.execPath,['tests/mcp-call.mjs','studio_export',JSON.stringify({sources:[],savePath:tmpdir(),exportType})],{encoding:'utf8',timeout:15000,windowsHide:true}));
    assert.equal(reply.code,'VIDEO_REQUIRES_UI');
    assert.equal(reply.started,false);
  }
});
