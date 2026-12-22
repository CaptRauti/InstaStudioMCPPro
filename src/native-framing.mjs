import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { readProject } from './project.mjs';

const run = promisify(execFile);
export const framingSchema = z.object({
  file: z.string().regex(/\.insproj$/i).describe('Timeline project file (read only)'),
  action: z.literal('inspect').default('inspect'),
}).strict();

function ratio(text) {
  if (typeof text !== 'string' || !/^\d+:\d+$/.test(text)) return null;
  const [w, h] = text.split(':').map(Number);
  return w && h && Number.isSafeInteger(w) && Number.isSafeInteger(h) ? w / h : null;
}

async function probe(file) {
  if (!isAbsolute(file) || /^[\\/]{2}/.test(file)) return null;
  try {
    if (!(await stat(file)).isFile()) return null;
    const { stdout } = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file',
      '-f', 'mov', '-select_streams', 'v:0', '-show_entries',
      'stream=width,height,sample_aspect_ratio:stream_side_data=rotation', '-of', 'json', file],
    { windowsHide: true, timeout: 10000 });
    const stream = JSON.parse(stdout).streams[0];
    return { width: stream.width, height: stream.height, sar: stream.sample_aspect_ratio ?? '1:1',
      rotation: stream.side_data_list?.find(item => item.rotation != null)?.rotation ?? 0 };
  } catch { return null; }
}

// Fit geometry only. Clip ratio enums and angular camera offsets are not canvas transforms.
export async function inspectFraming(project, sourceFor = probe) {
  const target = project.isPanoramic ? null : ratio(project.aspectRatio);
  const cache = new Map(), clips = [];
  for (const [trackIndex, track] of project.tracks.entries()) {
    if (track.type !== 0 || track.visible === false) continue;
    for (const [clipIndex, c] of (track.clips ?? []).entries()) {
      const row = { trackIndex, clipIndex, id: c.id, barRisk: 'unknown' };
      clips.push(row);
      if (typeof c.url !== 'string' || !/\.mp4$/i.test(c.url)) { row.reason = 'not-mp4'; continue; }
      if (!target) { row.reason = 'unsupported-canvas'; continue; }
      if (!cache.has(c.url)) cache.set(c.url, await sourceFor(c.url));
      const source = row.source = cache.get(c.url);
      const sar = ratio(source?.sar);
      if (!sar || !(source.width > 0 && source.height > 0)) { row.reason = 'source-unavailable'; continue; }
      const angle = source.rotation + (c.userRotateDegree ?? 0);
      if (!Number.isInteger(angle) || angle % 90 !== 0) { row.reason = 'unsupported-rotation'; continue; }
      const raw = source.width * sar / source.height;
      const relative = (angle % 180 ? 1 / raw : raw) / target;
      row.fillZoomFromFit = Math.max(relative, 1 / relative);
      row.barRisk = row.fillZoomFromFit <= 1 + 1e-9 ? 'matched' : relative > 1 ? 'top-bottom' : 'left-right';
    }
  }
  const atRisk = clips.filter(c => ['top-bottom', 'left-right'].includes(c.barRisk)).length;
  const unknown = clips.filter(c => c.barRisk === 'unknown').length;
  return { aspectRatio: project.aspectRatio, clips, atRisk, unknown, readOnly: true,
    basis: 'MP4 display geometry assuming fit; not rendered pixels. No verified flat scale or XY offset fields.' };
}

export async function nativeFraming(args) {
  const { file } = framingSchema.parse(args);
  return inspectFraming(await readProject(file));
}
