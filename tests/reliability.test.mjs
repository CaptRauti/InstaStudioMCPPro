import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { resourceReport, verifyOutput } from '../src/reliability.mjs';
import { waitForExportResult } from '../src/ui.mjs';
import { discoverMovie } from '../src/movie-resources.mjs';

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'MCP test ü '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const ff = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-n', ...args], { windowsHide: true });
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
