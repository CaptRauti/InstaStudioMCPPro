import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { statSync, rmSync, mkdtempSync, readFileSync } from 'node:fs';
import { mediaCardsFile } from './project.mjs';
import { localTrackingScope } from './tracking-scope.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { studioExe } from './studio-path.mjs';
import { capture, analyzeShot, sleep } from './ui.mjs';
import { ocrImage } from './ocr.mjs';

// A bright library grid looks like a player. Only accept an exact path in the
// player header, never a basename in the bin or a PID from the launcher.
export function classify(file, { lines, height, width, toolbarExport, player, dialogOpen }) {
  const text = lines.map(l => l.text).join('\n');
  if (/nicht gefunden|nicht unterstützt|import fehlgeschlagen|file not found|import failed|missing media/i.test(text)) return 'media-error';
  if (/neues projekt|new project|think bold|let your creativity run wild/i.test(text)) return 'library';
  if (width < 800 || height < 500 || /initializ|initialisier|starting studio/i.test(text)) return 'splash';
  if (dialogOpen || /lade dateien|loading files|importing|wird geladen/i.test(text)) return 'busy';
  if (!toolbarExport || player?.likelyEmpty !== false || !(player.meanLuma > 15)) return 'no-player';
  if (!/\b\d{1,2}:\d{2}:\d{2}\b/.test(text)) return 'no-timecode';
  const norm = s => s.trim().replaceAll('\\', '/').toLowerCase();
  const header = lines.filter(l => l.words?.length && l.words.every(w => w.y < height * .14 && w.x > width * .18 && w.x < width * .84));
  return header.some(l => norm(l.text) === norm(file)) ? 'candidate' : 'target-unverified';
}

function sample(file, remaining) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'studio-wait-'));
  try {
    const shot = capture({ out: path.join(dir, 'frame.png'), timeout: Math.min(8000, remaining()) });
    const { ownerPid, hwnd } = shot.window;
    const state = analyzeShot(shot.path);
    const ocr = ocrImage(shot.path, { timeout: Math.min(10000, remaining()) });
    return { ownerPid, hwnd, meanLuma: state.player.meanLuma, toolbar: !!state.toolbarExport,
      phase: ocr.ok ? classify(file, { ...state, lines: ocr.lines }) : 'ocr-failed' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function waitForMedia({ file, pid, timeoutMs = 45000, pollMs = 1000 },
  { probe = sample, now = () => performance.now(), pause = sleep } = {}) {
  const start = now(), deadline = start + timeoutMs;
  const remaining = () => Math.max(1, Math.ceil(deadline - now()));
  let last, candidate, attempts = 0, redirected = false;
  const phases = [];
  const finish = status => ({ loaded: status === 'loaded', status, attempts, redirected,
    elapsedMs: Math.round(now() - start), phases, last });
  while (now() < deadline) {
    attempts++;
    try { last = await probe(file, remaining); }
    catch (e) {
      const phase = e.detail?.code === 'WINDOW_UNRESPONSIVE' ? 'unresponsive' : e.detail?.iconic ? 'minimized'
        : /window not found/i.test(e.message) ? 'no-window' : 'probe-error';
      last = { phase, error: e.message };
    }
    if (pid && last.ownerPid && last.ownerPid !== pid) redirected = true;
    if (phases.at(-1) !== last.phase) phases.push(last.phase);
    // Keep an explicit native hang verdict even when the ping used up the budget.
    // Never promote a late positive sample to success.
    if (['unresponsive','minimized','media-error'].includes(last.phase)) return finish(last.phase);
    if (now() >= deadline) return finish('timeout');
    if (last.phase === 'probe-error') return finish(last.phase);
    if (last.phase === 'candidate' && last.ownerPid && last.hwnd) {
      if (candidate?.ownerPid === last.ownerPid && candidate.hwnd === last.hwnd) return finish('loaded');
      candidate = last;
    } else candidate = null;
    await pause(Math.min(pollMs, remaining()));
  }
  return finish('timeout');
}

// Re-read the registry after imports. Do not expose paths of other cards or
// use a unique caption as proof that the player is showing this file.
export function cardEvidence(file, cards) {
  if (!Array.isArray(cards)) return { status: 'index-unavailable' };
  const key = value => typeof value === 'string' ? path.win32.normalize(value).toLowerCase() : null;
  const target = key(file);
  const matches = cards.filter(c => key(c?.uuid) === target);
  if (matches.length !== 1) return { status: matches.length ? 'duplicate-path' : 'not-indexed' };
  const label = s => typeof s === 'string' ? s.trim().normalize('NFC').toLowerCase() : '';
  const names = c => [label(c?.display_name), label(c?.remark_name)].filter(Boolean);
  const labels = names(matches[0]);
  if (!labels.length) return { status: 'no-caption' };
  const captionMatches = cards.filter(c => names(c).some(n => labels.includes(n))).length;
  return { status: captionMatches === 1 ? 'unique-caption' : 'ambiguous-caption', captionMatches };
}
function inspectLibrary(file) {
  let cards;
  try { cards = JSON.parse(readFileSync(mediaCardsFile(), 'utf8')).media_cards; } catch { /* unknown */ }
  return { card: cardEvidence(file, cards), tracking: localTrackingScope({ url: file }) };
}

export async function openMedia({ file, waitForLoad, observeOnly, libraryCheckOnly, timeoutMs, pollMs },
  { resolveExe = studioExe, launch = spawn, wait = waitForMedia, inspect = inspectLibrary } = {}) {
  const result = { file, launched: false, loaded: null };
  try {
    if (!path.isAbsolute(file) || !statSync(file, { throwIfNoEntry: false })?.isFile())
      return { ...result, status: 'invalid-file', error: 'file not found or not an absolute file path' };
    if (libraryCheckOnly) return { ...result, status: 'library-check', ...inspect(file) };
    if (!observeOnly) {
      const exe = resolveExe();
      if (!exe || !statSync(exe, { throwIfNoEntry: false })?.isFile())
        return { ...result, status: 'missing-executable', error: 'Studio executable not found' };
      const child = launch(exe, [file], { detached: true, stdio: 'ignore' });
      await once(child, 'spawn');
      child.unref();
      Object.assign(result, { launched: true, exe, pid: child.pid });
      if (!waitForLoad) return { ...result, status: 'launched' };
    }
  } catch (e) { return { ...result, status: 'launch-error', error: e.message }; }
  return { ...result, ...await wait({ file, pid: result.pid, timeoutMs, pollMs }) };
}
