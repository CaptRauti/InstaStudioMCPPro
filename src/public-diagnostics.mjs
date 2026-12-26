import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { LOG_AREAS, studioLogRoot } from './logs.mjs';
import { classifyLogText } from './media-errors.mjs';
import { probeSource } from './project.mjs';

export const logSchema = {
  action: z.enum(['list', 'sessions', 'explain']).optional(),
  area: z.enum(LOG_AREAS).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  text: z.string().trim().min(1).max(32768).optional(),
};

export async function logSummary({ action = 'list', area, limit = 5, text }) {
  if (action === 'explain') {
    if (!text) throw Error('Supply a manually redacted plain-text excerpt in text. No files are opened.');
    const { hits, actionable, benign } = classifyLogText(text);
    return { scope: 'provided excerpt only', actionable, benign,
      hits: hits.map(({ id, severity, count, plain, action }) => ({ id, severity, count, plain, action })) };
  }
  const areas = [];
  for (const name of area ? [area] : action === 'sessions' ? ['studio'] : LOG_AREAS) {
    try {
      const entries = await readdir(path.join(studioLogRoot(), name), { withFileTypes: true });
      const sessions = entries.filter(e => e.isDirectory() && /^\d{4}(?:_\d{2}){5}_\d+$/.test(e.name))
        .map(e => e.name).sort().reverse();
      const info = { area: name, status: 'ok', sessionCount: sessions.length,
        topLevelLogFiles: entries.filter(e => e.isFile() && /\.log$/i.test(e.name)).length };
      if (action === 'sessions') info.starts = sessions.slice(0, limit).map(s => s.slice(0, 19));
      areas.push(info);
    } catch (e) {
      areas.push({ area: name, status: e.code === 'ENOENT' ? 'missing' : 'unreadable' });
    }
  }
  return { scope: 'directory metadata only', areas };
}

const label = z.string().trim().min(1).max(80);
const fields = { camera: label, fov: label, videoPhoto: z.enum(['Video', 'Photo']), mode: label, aspect: label };
const degrees = z.number().finite().min(0).max(360);
const profile = z.array(z.object({ ...fields, min: degrees, max: degrees }).strict()
  .refine(row => row.min <= row.max)).max(5000);
export const cameraSchema = { ...z.object(fields).partial().shape, angle: degrees.optional(), file: z.string().optional() };

export async function cameraSummary(query) {
  const out = { source: 'no profile', cameras: [] };
  if (query.file !== undefined) {
    if (!path.isAbsolute(query.file) || !/\.(mp4|mov|insv|mkv|lrv)$/i.test(query.file)) throw Error('Expected an absolute local video path');
    out.observed = probeSource(query.file);
    if (!out.observed) throw Error('No readable video stream. Check the file and ffprobe.');
  }
  const file = process.env.INSTA360_CAMERA_PROFILE;
  let rows = [];
  if (file) {
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > 1048576) throw Error();
      rows = profile.parse(JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')));
    } catch { throw Error('Invalid INSTA360_CAMERA_PROFILE. Check the JSON rules and 1 MiB size limit.'); }
    out.source = 'operator profile';
    out.cameras = [...new Set(rows.map(r => r.camera))].sort();
  } else out.hint = 'Use file for observed stream properties or configure INSTA360_CAMERA_PROFILE for FOV rules.';
  const matches = rows.filter(row => Object.keys(fields).every(k => query[k] == null || row[k].toLowerCase() === query[k].toLowerCase()));
  out.matchedRules = matches.length;
  if (query.camera) out.rules = matches.slice(0, 60);
  if (query.angle != null) {
    const rule = matches[0];
    out.validation = query.camera && matches.length === 1
      ? { valid: query.angle >= rule.min && query.angle <= rule.max, rule }
      : { valid: null, reason: 'Specify a camera and match exactly one operator rule.' };
  }
  return out;
}
