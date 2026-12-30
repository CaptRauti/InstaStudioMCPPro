import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { readPaths } from './prefs.mjs';

// Do not open a media path obtained from untrusted JSON. Compare local Studio
// index strings only. This is diagnostic evidence, never permission to write.
function key(value) {
  return typeof value === 'string' && /^[a-z]:[\\/]/i.test(value)
    ? win32.normalize(value).toLowerCase().replace(/\\+$/, '') : null;
}
function inside(dir, value) {
  const root = key(dir), target = key(value);
  return root && target ? target.startsWith(root + '\\') : null;
}
export function trackingScope(clip, index) {
  const media = key(clip.url);
  const unknown = { status: 'unknown', isolationVerified: false };
  if (!media || !Array.isArray(index?.entries)) return unknown;
  const matches = [];
  for (const entry of index.entries) {
    if (!Array.isArray(entry?.media_instances)) continue;
    for (const instance of entry.media_instances) {
      if (key(instance?.media_id) === media) matches.push({ entry, instance });
    }
  }
  if (matches.length !== 1) return { ...unknown, status: matches.length ? 'ambiguous' : 'not-indexed' };
  const { entry, instance } = matches[0];
  const save = clip.deep_track?.save_path;
  const inInstance = inside(instance.project_dir, save);
  const inSharedRoot = inside(entry.shared_deep_track_project_path, save);
  const instances = entry.media_instances.length;
  const shared = entry.shared === true || instances > 1 || inSharedRoot === true;
  return { status: shared ? 'shared' : inInstance === false ? 'external' : inInstance ? 'instance-path' : 'unknown',
    instances, inInstance, inSharedRoot, isolationVerified: false };
}
export function localTrackingScope(clip) {
  try {
    const root = readPaths().paths.footage_project_location;
    if (key(root)) return trackingScope(clip, JSON.parse(readFileSync(join(root, 'footage_mapping_index.json'), 'utf8')));
  } catch { /* Missing or changing index: no isolation claim. */ }
  return trackingScope(clip, null);
}

// Saved frame counts can differ from the file by one frame. Do not certify
// a mode, camera or source type from an extension or a long enough duration.
export function autoFrameEvidence(clip) {
  const frames = clip.sourceFrames, fps = clip.fps;
  const seconds = Number.isSafeInteger(frames) && frames > 0 && Number.isFinite(fps) && fps > 0 ? frames / fps : null;
  const length = seconds === null ? 'unknown' : seconds <= 10 ? 'too-short' : 'above-threshold';
  return { savedSourceSeconds: seconds, length, insv: typeof clip.url === 'string' ? /\.insv$/i.test(clip.url) : null,
    eligible: null, nativeAnalysisVerified: false };
}
