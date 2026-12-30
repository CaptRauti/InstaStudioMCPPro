import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, isAbsolute, extname } from 'node:path';
import { keyframeNodes } from '../src/keyframes.mjs';

// Probe a bundle marker only. This is not a version check or proof of compatibility.
export async function status() {
  const candidates = process.platform === 'darwin' ? [process.env.STUDIO_APP,
    '/Applications/Insta360 Studio.app', join(homedir(), 'Applications', 'Insta360 Studio.app')] : [];
  let bundleMarker = candidates.length ? 'not-found' : 'not-applicable';
  for (const app of candidates.filter(Boolean)) {
    if (!isAbsolute(app) || extname(app) !== '.app') continue;
    try {
      if ((await stat(join(app, 'Contents', 'Info.plist'))).isFile()) {
        bundleMarker = 'found';
        break;
      }
    } catch (e) {
      if (e.code !== 'ENOENT') bundleMarker = 'unknown';
    }
  }
  return { platform: process.platform, arch: process.arch, node: process.version,
    bundleMarker, readOnly: true, studioAutomation: false, export: false };
}

export function summarize(data) {
  if (!Array.isArray(data?.tracks)) throw new Error('Expected timeline tracks');
  const counts = { tracks: data.tracks.length, clips: 0, transitions: 0, viewKeyframes: 0 };
  for (const track of data.tracks) {
    if (!Array.isArray(track?.clips) || !Array.isArray(track.transitions ?? [])) throw new Error('Invalid track');
    counts.clips += track.clips.length;
    counts.transitions += track.transitions?.length ?? 0;
    for (const clip of track.clips) {
      const keys = clip?.key_frame_track;
      if (!clip || typeof clip !== 'object' || Array.isArray(clip) ||
          (keys != null && (typeof keys !== 'object' || Array.isArray(keys) || !Array.isArray(keys.node_list ?? [])))) {
        throw new Error('Invalid clip');
      }
      counts.viewKeyframes += keyframeNodes(clip).length;
    }
  }
  return counts;
}

// Only the operator selects a file, once at startup. Never follow media references.
export async function inspect(file) {
  return summarize(await readTimeline(file));
}
export async function readTimeline(file) {
  const limit = 16 * 1024 * 1024;
  if (!isAbsolute(file) || extname(file).toLowerCase() !== '.insproj' || !(await stat(file)).isFile()) throw new Error('Expected timeline file');
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error('Invalid size');
    const buffer = Buffer.alloc(info.size + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used !== info.size) throw new Error('File changed');
    return JSON.parse(buffer.toString('utf8', 0, used).replace(/^\uFEFF/, ''));
  } finally { await handle.close(); }
}
