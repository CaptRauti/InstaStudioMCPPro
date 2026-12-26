import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mediaCommand } from '../src/highlights.mjs';
import { apply, batch, detect, identify, preview, match, audit } from '../src/ilog.mjs';

test('Never infer I-Log from bit depth, model or matrix', () => {
  assert.equal(identify({model:'Insta360 X6',color_space:'bt709',pix_fmt:'yuv420p10le'}).profile,'unknown');
  assert.equal(identify({model:'Insta360 Luna Ultra',color_mode:'I-Log'}).camera,'Luna');
  assert.equal(identify({color_mode:'I-Log',picture_profile:'Standard'}).profile,'unknown');
});
test('Local cube, preview, verification, duplicate protection, match and batch failures',async t => {
  const dir = await mkdtemp(join(tmpdir(),'lut test '));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file=join(dir,'in.mp4'), output=join(dir,'out.mp4'), cube=join(dir,"custom, look's.cube");
  await mediaCommand('ffmpeg',['-f','lavfi','-i','color=red:s=160x90:r=12:d=1',file]);
  await writeFile(cube,'LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n');
  const job={file,output,cube,mode:'custom'};
  await assert.rejects(apply({file,output,mode:'auto'}),/confirm manually/);
  const png = join(dir,'compare.png');
  await preview({...job,output:png,at:0});
  assert.equal((await readFile(png)).toString('ascii',1,4),'PNG');
  const r = await batch({jobs:[job,job]});
  assert.equal(r.results[0].output,output);
  assert.match(r.results[1].error,/EEXIST/);
  assert.equal((await detect({file:output})).frames,12);
  assert.ok((await audit({file:output,at:0})).meanRGB[2]>220);
  await assert.rejects(apply({...job,file:output}),/Already converted/);
  assert.equal((await apply({file,mode:'bypass'})).output,file);
  const m = await match({file,at:0,reference:output,referenceAt:0,output:join(dir,'match.mp4')});
  assert.ok(m.delta[2]>0 && m.delta[0]<0);
});
