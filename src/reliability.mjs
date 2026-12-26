import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { discoverMovie } from './movie-resources.mjs';
import { projectsRoot } from './pipeline.mjs';
import { studioExe } from './studio-path.mjs';
import { probeMedia } from './export-verify.mjs';

const run = promisify(execFile);
const local = z.string().refine(p => isAbsolute(p) && !/^[/\\]{2}/.test(p), 'Use an absolute local path');
export const preflightSchema = { templateRoot: local.optional(), modelDir: local.optional() };
const hints = {
  template: 'Provide a 30 fps 16:9 timeline with a stabilized INSV clip.',
  flatTemplate: 'Provide a 30 fps timeline starting with an MP4 clip.',
  musicProject: 'Use a single audible WAV starting at zero and spanning the timeline.',
  models: 'Set INSTA360_MODEL_DIR to a folder containing a matching .prototxt and .caffemodel pair.',
};
export function resourceReport(found) {
  return Object.entries(hints).map(([role, hint]) => {
    const count = found[role].length;
    return { role, count, status: count === 1 ? 'candidate' : count ? 'ambiguous' : 'missing',
      next: count === 1 ? null : count ? `Specify ${role === 'models' ? 'network and weights' : role} explicitly.` : hint };
  });
}
async function available(command, args) {
  try { await run(command, args, { timeout: 15000, windowsHide: true }); return true; }
  catch { return false; }
}
export async function preflight({ templateRoot = process.env.INSTA360_TEMPLATE_ROOT || projectsRoot(), modelDir = process.env.INSTA360_MODEL_DIR } = {}) {
  const [ffmpeg, ffprobe, python] = await Promise.all([available('ffmpeg', ['-version']), available('ffprobe', ['-version']),
    available('python', ['-c', 'import cv2,numpy'])]);
  const exe = studioExe();
  const studio = Boolean(exe && await stat(exe).then(s => s.isFile(), () => false));
  const checks = { windows: process.platform === 'win32', node: Number(process.versions.node.split('.')[0]) >= 20, studio, ffmpeg, ffprobe, python };
  const fixes = { windows: 'Use the Windows build on Windows.', node: 'Use Node 20 or newer.', studio: 'Set INSTA360_STUDIO_DIR to the Studio executable folder.', ffmpeg: 'Add ffmpeg to the client PATH.', ffprobe: 'Add ffprobe to the client PATH.', python: 'Check python, OpenCV and NumPy on the client PATH.' };
  const next = Object.keys(checks).filter(key => !checks[key]).map(key => fixes[key]);
  const base = { ok: !next.length, checks, next };
  try {
    const found = await discoverMovie({ root: templateRoot, models: modelDir });
    const resources = resourceReport(found);
    const pair = found.models.length === 1 ? found.models[0] : null;
    const modelLoaded = pair && python ? await available('python', ['-c', 'import cv2,sys;sys.exit(int(cv2.dnn.readNetFromCaffe(*sys.argv[1:]).empty()))', pair.network, pair.weights]) : null;
    return { ...base, resources, unreadable: found.unreadable, modelLoaded,
      movieDefaults: resources.every(r => r.count === 1) && modelLoaded === true && !found.unreadable };
  } catch { return { ...base, movieDefaults: false, resourceError: 'Check access to templateRoot and modelDir.' }; }
}

const positive = z.number().finite().positive();
export const verifySchema = {
  file: local, width: positive.int().optional(), height: positive.int().optional(), fps: positive.optional(),
  frames: positive.int().optional(), duration: positive.optional(), requireAudio: z.boolean().optional(),
  decode: z.boolean().optional(), timeoutMs: positive.int().max(7200000).optional(),
};
export async function verifyOutput({ file, width, height, fps, frames, duration, requireAudio = false, decode = true, timeoutMs = 900000 }) {
  const fail = (code, next) => ({ ok: false, code, next });
  const snapshot = () => stat(file, { bigint: true }).then(s => s.isFile() && s.size > 0n ? `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : null, () => null);
  const before = await snapshot();
  if (!before) return fail('NO_OUTPUT', 'Check the destination and wait for the export to finish.');
  const media = probeMedia(file, { retries: 0 });
  if (!media?.width || !media.height || !(media.duration > 0) || !(media.fps > 0)) return fail('UNREADABLE_VIDEO', 'Check ffprobe, video stream and container finalization.');
  const failures = [];
  if (width && media.width !== width) failures.push('width');
  if (height && media.height !== height) failures.push('height');
  if (fps && Math.abs(media.fps - fps) > 0.02) failures.push('fps');
  if (duration && Math.abs(media.duration - duration) > 1 / media.fps + 0.001) failures.push('duration');
  if (requireAudio && !media.hasAudio) failures.push('audio');
  let decodedFrames = null;
  if (decode || frames != null) {
    try {
      const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-abort_on', 'empty_output_stream', '-nostats', '-stats_period', '30', '-progress', 'pipe:1', '-i', file, '-map', '0:V:0', '-map', '0:a:0?', '-fps_mode', 'passthrough', '-f', 'null', '-'], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4194304 });
      decodedFrames = Number([...stdout.matchAll(/^frame=\s*(\d+)/gm)].at(-1)?.[1]);
      if (!decodedFrames || !stdout.includes('progress=end')) return fail('INCOMPLETE_DECODE', 'Check the file and FFmpeg progress.');
      if (frames && decodedFrames !== frames) failures.push('frames');
    } catch (e) {
      return fail(e.killed ? 'DECODE_TIMEOUT' : e.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'DECODE_FAILED', 'Check FFmpeg and the source. Keep the output for diagnosis.');
    }
  }
  if (before !== await snapshot()) return fail('OUTPUT_CHANGED', 'Retry after the file stops changing.');
  const { file: ignored, ...info } = media;
  return { ok: failures.length === 0, code: failures.length ? 'OUTPUT_MISMATCH' : 'OK', failures, decodedFrames, media: info };
}
