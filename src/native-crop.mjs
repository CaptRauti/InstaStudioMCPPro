import { keyframeNodes, toRadians } from './keyframes.mjs';

const cap = (value, limit) => Math.max(-limit, Math.min(limit, value));

/** Pure, single-shot proposal. Input is a native JSON clip and one render_feedback.choose
 * tuple. No shot selection, timeline matching or writing here. All deltas are radians.
 * Uncalibrated rectilinear approximation: horizontal FOV, right = +pan, up = +tilt.
 * A crop is not equivalent to rotating the lens, especially with roll or dewarping.
 */
export function proposeNativeCrop(source, crop320) {
  if (!Array.isArray(crop320) || crop320.length !== 3 || ![...crop320].every(Number.isInteger)) {
    throw new TypeError('Expected integer crop320 = [width, x, y]');
  }
  const [w, x, y] = crop320;
  const h = w * 9 / 16;
  if (w < 240 || w > 320 || !Number.isInteger(h) || x < 0 || y < 0 || x + w > 320 || y + h > 180) {
    throw new RangeError('Invalid 16:9 crop320 outside feedback range');
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new TypeError('Expected native clip');
  const clip = structuredClone(source);
  const keys = keyframeNodes(clip);
  const delta = { pan: 0, tilt: 0, fov: 0 };
  const report = { clip, delta, keyCount: keys.length, calibrated: false, assumption: 'right=+pan, up=+tilt, horizontal FOV' };
  if (w === 320) return { ...report, status: 'identity' };
  if (!keys.length) return { ...report, status: 'no-view-keys' };

  // One offset for the entire shot preserves the authored moves, even at a limit.
  let narrowest = Math.PI, low = -Math.PI / 2, high = Math.PI / 2;
  for (const key of keys) {
    if (![key.pan, key.tilt, key.fov].every(Number.isFinite) || Math.abs(key.tilt) > Math.PI / 2 ||
        key.fov <= 0 || key.fov >= Math.PI) throw new RangeError('Invalid native view key angles');
    if (key.is_headtrack || key.auto_fov) return { ...report, status: 'automatic-view' };
    narrowest = Math.min(narrowest, key.fov);
    low = Math.max(low, -Math.PI / 2 - key.tilt);
    high = Math.min(high, Math.PI / 2 - key.tilt);
  }
  // Use half the inferred correction, at most 5° yaw, 3° pitch and 6° FOV reduction.
  // Never zoom tighter than 60° or change an already narrower lens to meet that floor.
  const focal = 160 / Math.tan(narrowest / 2);
  delta.pan = cap(Math.atan2(x + w / 2 - 160, focal) / 2, toRadians(5));
  const pitch = cap(Math.atan2(90 - y - h / 2, focal) / 2, toRadians(3));
  delta.tilt = Math.max(low, Math.min(high, pitch));
  delta.fov = Math.min(0, Math.max(Math.atan2(w / 2, focal) - narrowest / 2,
    -toRadians(6), toRadians(60) - narrowest));
  // Native curves can run through -180° to -188°. Never wrap individual keys.
  for (const key of keys) {
    if (delta.pan) key.pan += delta.pan;
    if (delta.tilt) key.tilt += delta.tilt;
    if (delta.fov) key.fov += delta.fov;
  }
  return { ...report, status: Object.values(delta).some(Boolean) ? 'proposed' : 'limited' };
}
