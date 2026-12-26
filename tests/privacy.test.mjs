import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { privacy } from '../src/privacy.mjs';

const python = process.env.INSTA360_PYTHON || 'python';
test('privacy rejects remote paths and inconsistent write requests', async () => {
  for (const file of ['https://example.org/a.mp4', '//server/share/a.mov', 'clip.mp4']) {
    await assert.rejects(privacy({ file }), /absolute local path/);
  }
  const file = resolve('clip.mp4');
  await assert.rejects(privacy({ file, action: 'pixelate' }), /output/);
  await assert.rejects(privacy({ file, output: file }), /output/);
});

test('real portrait: inspect, pixelate every frame, verify pixels and refuse overwrite', async t => {
  if (spawnSync(python, ['-c', 'import cv2, matplotlib']).status !== 0) {
    return t.skip('Requires opencv-python and the optional matplotlib portrait fixture');
  }
  const dir = mkdtempSync(resolve('privacy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'portrait.mp4'), output = join(dir, 'silent.mp4');
  const run = (code, ...args) => execFileSync(python, ['-c', code, ...args], { windowsHide: true });
  run(`import cv2 as cv, sys, matplotlib, pathlib
image = cv.imread(str(pathlib.Path(matplotlib.get_data_path())/'sample_data'/'grace_hopper.jpg'))
out = cv.VideoWriter(sys.argv[1], cv.VideoWriter_fourcc(*'mp4v'), 10, (512,600))
for i in range(4): out.write(image)
out.release()`, file);
  const original = readFileSync(file);
  const report = await privacy({ file });
  assert.equal(report.framesWithDetections, 4);
  assert.ok(report.counts.faces >= 4);
  const request = { file, action: 'pixelate', target: 'faces', output };
  const result = await privacy(request);
  assert.equal(result.frames, 4);
  assert.equal(result.framesWithDetections, 4);
  assert.equal(result.silent, true);
  run(`import cv2 as cv, sys
a,b = [cv.VideoCapture(p) for p in sys.argv[1:]]
for i in range(4):
    x,y = [v.read()[1][120:310,170:350] for v in (a,b)]
    assert cv.absdiff(x,y).mean() > 10
    assert cv.Laplacian(y,cv.CV_64F).var() < cv.Laplacian(x,cv.CV_64F).var()
assert not b.read()[0]`, file, output);
  const saved = readFileSync(output);
  assert.equal(saved.length, result.bytes);
  await assert.rejects(privacy(request), /overwrite/);
  await assert.rejects(privacy({ ...request, output: file }), /overwrite/);
  assert.deepEqual(readFileSync(output), saved);
  assert.deepEqual(readFileSync(file), original);
});
