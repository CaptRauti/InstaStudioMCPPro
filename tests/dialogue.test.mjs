import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { dialogue } from '../src/dialogue.mjs';

const ff = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-n', ...args], { windowsHide: true, maxBuffer: 4000000 });
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');

test('refuse remote input and unconfirmed mixing', async () => {
  await assert.rejects(dialogue({source:'https://example.org/a.wav'}), /Local paths/);
  await assert.rejects(dialogue({action:'mix', output:'new.wav'}), /confirmation/);
});

test('speech over a background, rights binding and measured music envelope', async t => {
  const dir = mkdtempSync(join(process.cwd(), 'dialogue-test-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const [source, music, evidence, output] = ['source.wav','bed.wav','permission.txt','mix.wav'].map(x => join(dir,x));
  writeFileSync(evidence, 'Generated test tone for this test only', {flag:'wx'});
  ff('-f','lavfi','-i','sine=frequency=600:duration=1:sample_rate=48000',music);
  assert.deepEqual((await dialogue({source:music})).intervals, []);
  ff('-f','lavfi','-i',"flite=text='Here is a short dialogue for the audio test',adelay=1000,apad=pad_dur=2[a];sine=f=220:d=12,volume=0.1[b];[a][b]amix=duration=first:normalize=0",'-ar','48000','-ac','2',source);
  const files = {music,evidence};
  const rights = await dialogue({action:'rights', ...files});
  assert.deepEqual(rights, {confirmed:false, licenseVerified:false, musicSha256:sha(music), evidenceSha256:sha(evidence)});
  const confirmation = {confirmed:true, musicSha256:sha(music), evidenceSha256:sha(evidence)};
  const request = {action:'mix', source, ...files, output, confirmation};
  for (const key of ['musicSha256','evidenceSha256']) await assert.rejects(dialogue({...request,confirmation:{...confirmation,[key]:'0'.repeat(64)}}), /mismatch/);
  const result = await dialogue(request);
  assert.equal(result.outputSha256, sha(output));
  assert.equal(result.rights.confirmed, true);
  assert.ok(result.intervals[0].startSec > .7 && result.intervals[0].startSec < 1.4);
  assert.ok(result.intervals.at(-1).endSec < result.durationSec - 1);
  const pcm = path => ff('-i',path,'-f','s16le','pipe:1');
  const original = pcm(source), mixed = pcm(output);
  assert.equal(mixed.length, original.length);
  function residual(start) {
    let power = 0;
    for (let i = 0; i < 9600; i++) {
      const pos = (Math.round(start * 48000) + i) * 4;
      power += (mixed.readInt16LE(pos) - original.readInt16LE(pos) * result.scale) ** 2;
    }
    return 10 * Math.log10(power / 9600);
  }
  const drop = residual(1.45) - residual(.2);
  t.diagnostic(JSON.stringify({intervals:result.intervals, dropDb:drop, bytes:readFileSync(output).length}));
  assert.ok(Math.abs(drop + 15) < .1);
  assert.ok(Math.abs(residual(result.durationSec - .5) - residual(.2)) < .1);
  await assert.rejects(dialogue(request), /EEXIST/);
  assert.equal(sha(output), result.outputSha256);
});
