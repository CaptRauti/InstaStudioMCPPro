import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openMedia, classify, waitForMedia, cardEvidence } from '../src/open-media.mjs';

const file = 'C:/scratch/test.mp4';
test('library check never launches, clicks or confirms loading', async () => {
  const r = await openMedia({ file:process.execPath, libraryCheckOnly:true, waitForLoad:true },
    { resolveExe:assert.fail, wait:assert.fail, inspect:()=>({card:{status:'unique-caption'}}) });
  assert.equal(r.status,'library-check');
  assert.equal(r.launched,false);
  assert.equal(r.loaded,null);
});
test('duplicate captions including remarks do not expose other paths', () => {
  const card = { uuid:file.toUpperCase().replaceAll('/','\\'), display_name:'Test.mp4' };
  assert.equal(cardEvidence(file,[card]).status,'unique-caption');
  for (const field of ['remark_name','display_name'])
    assert.deepEqual(cardEvidence(file,[card,{uuid:'D:/private.mp4',[field]:' test.MP4 '}]),
      {status:'ambiguous-caption',captionMatches:2});
  assert.equal(cardEvidence(file,[card,card]).status,'duplicate-path');
  assert.equal(cardEvidence(file,[]).status,'not-indexed');
  assert.equal(cardEvidence(file,null).status,'index-unavailable');
  assert.equal(cardEvidence(file,[{uuid:file}]).status,'no-caption');
});
const header = { text: file, words: [{ x: 420, y: 30 }] };
const clock = { text: '00:00:02' };
const player = { meanLuma: 77, likelyEmpty: false };
const state = { player, width: 1384, height: 900, toolbarExport: {}, lines: [header, clock] };
const phase = changes => classify(file, { ...state, ...changes });

test('library grid can look nonempty; refuse even with a matching label', () => {
  assert.equal(phase({ lines: [...state.lines, { text: '+ Neues Projekt' }] }), 'library');
  assert.equal(phase({ width: 530 }), 'splash');
  assert.equal(phase({ toolbarExport: null }), 'no-player');
  assert.equal(phase({ player: { ...player, meanLuma: 14 } }), 'no-player');
  assert.equal(phase({ lines: [header] }), 'no-timecode');
});
test('require exact path in header rather than a card, prefix or same basename', () => {
  for (const text of ['test.mp4', file + '.old', 'D:/scratch/test.mp4'])
    assert.equal(phase({ lines: [{ ...header, text }, clock] }), 'target-unverified');
  assert.equal(phase({ lines: [{ ...header, words: [{x: 500, y: 390}] }, clock] }), 'target-unverified');
  assert.equal(phase({}), 'candidate');
});
test('blocking signals outrank positive visual evidence', () => {
  assert.equal(phase({ dialogOpen: true }), 'busy');
  assert.equal(phase({ lines: [...state.lines, { text: 'Medium nicht gefunden' }] }), 'media-error');
});
function simulate(seq, timeoutMs = 1000) {
  let t = 0;
  return waitForMedia({ file, pid: 7, pollMs: 250, timeoutMs }, {
    now: () => t, pause: ms => { t += ms; }, probe: () => {
      const item = seq.shift() ?? 'library';
      if (item instanceof Error) throw item;
      return { ownerPid: 8, hwnd: 3, ...(typeof item === 'string' ? {phase: item} : item) };
    } });
}
test('handoff and splash are not success; consecutive confirmations are', async () => {
  const r = await simulate(['splash', 'library', 'candidate', 'candidate']);
  assert.equal(r.redirected, true);
  assert.equal(r.loaded, true);
  assert.equal(r.attempts, 4);
  assert.deepEqual(r.phases, ['splash','library','candidate']);
});
test('timeout on changed window or intervening loss of evidence', async () => {
  for (const middle of [{phase:'candidate',hwnd:4}, {phase:'candidate',ownerPid:9}, 'no-player']) {
    const r = await simulate(['candidate',middle,'candidate'], 750);
    assert.equal(r.status, 'timeout');
    assert.equal(r.loaded, false);
    assert.equal(r.elapsedMs, 750);
  }
});
test('native ping refusal stops polling; absent window remains transient', async () => {
  const r = await simulate([new Error('window not found'), Object.assign(new Error('ping'), {detail:{code:'WINDOW_UNRESPONSIVE'}})]);
  assert.equal(r.status, 'unresponsive');
  assert.equal(r.attempts, 2);
  assert.deepEqual(r.phases, ['no-window','unresponsive']);
});
test('deadline preserves a native hang but never accepts a late confirmation', async () => {
  for (const hang of [true,false]) {
    let t = 0;
    const r = await waitForMedia({file,pid:7,timeoutMs:500,pollMs:250}, {
      now:()=>t, pause:ms=>{t+=ms;}, probe:()=>{
        if (t) {
          t=501;
          if (hang) throw Object.assign(Error('ping'),{detail:{code:'WINDOW_UNRESPONSIVE'}});
        }
        return {phase:'candidate',ownerPid:8,hwnd:3};
      }
    });
    assert.equal(r.status,hang?'unresponsive':'timeout');
    assert.equal(r.loaded,false);
    assert.equal(r.phases.at(-1),r.last.phase);
  }
});
test('observeOnly never spawns', async () => {
  const r = await openMedia({ file: process.execPath, observeOnly:true }, { resolveExe: () => assert.fail(), wait: async () => ({status:'timeout',loaded:false}) });
  assert.equal(r.launched,false);
  assert.equal(r.status,'timeout');
});
test('spawn errors are handled asynchronously; default launch does not assert loading', async () => {
  for (const event of ['spawn','error']) {
    const launch = () => {
      const child = Object.assign(new EventEmitter(), {pid:5,unref() {}});
      queueMicrotask(() => child.emit(event, new Error('denied')));
      return child;
    };
    const r = await openMedia({ file: process.execPath }, {resolveExe: () => process.execPath, launch});
    assert.equal(r.launched,event === 'spawn');
    assert.equal(r.loaded,null);
    assert.equal(r.status,event === 'spawn' ? 'launched' : 'launch-error');
  }
});
