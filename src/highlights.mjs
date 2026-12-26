// Local, flat video only. Use Studio to stitch and reframe proprietary camera footage first.
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

export const renderContext = new AsyncLocalStorage();
const run = promisify(execFile);
export async function mediaCommand(program, args, cwd) {
  const signal = renderContext.getStore()?.signal;
  signal?.throwIfAborted();
  try {
    const { stdout } = await run(program, ["-v", "error", ...args], {
      signal, cwd, encoding: "buffer", windowsHide: true, timeout: 1800000, maxBuffer: 64 * 1024 ** 2,
    });
    return stdout;
  } catch (e) {
    throw new Error(program + ": " + (e.stderr?.toString().slice(-1200) || e.code || e.message));
  }
}

export async function probe(file) {
  const path = resolve(file);
  if (!(await stat(path)).isFile()) throw new Error("Expected local media file");
  const info = JSON.parse(await mediaCommand("ffprobe", ["-protocol_whitelist", "file",
    "-show_streams", "-show_format", "-of", "json", path]));
  const video = info.streams.find(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  return { path, lutConverted: info.format.tags?.comment === 'MCP-LUT-Rec709', duration: Number(video?.duration ?? info.format.duration),
    audioSeconds: Number(info.streams.find(s => s.codec_type === "audio")?.duration),
    audio: info.streams.some(s => s.codec_type === "audio"), video };
}

const width = 96, height = 54, size = width * height, hz = 3;
export async function sample(path, start, duration, rgb=false) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 3600)
    throw new Error("Analysis requires a positive duration up to one hour per file");
  const pixels = await mediaCommand("ffmpeg", ["-nostdin", "-ss", String(start),
    "-protocol_whitelist", "file", "-i", path, "-t", String(duration), "-an",
    "-vf", `fps=${hz},scale=${width}:${height},format=${rgb?'rgb24':'gray'}`, "-f", "rawvideo", "pipe:1"]);
  const stride=size*(rgb?3:1);
  if (pixels.length < stride || pixels.length%stride) throw new Error("No complete video samples");
  return Array.from({ length: pixels.length / stride }, (_, i) => pixels.subarray(i * stride, (i + 1) * stride));
}

const unit = x => Math.max(0, Math.min(1, x));

// Full-range 96x54 luma. Apply losses per frame so a flash cannot hide a bad interval.
export function shotQuality(frames) {
  const result = { score: 0, underexposure: 0, overexposure: 0, lowDetail: 0, blur: 0 };
  for (const [k, a] of frames.entries()) {
    const prev = frames[k - 1] ?? a;
    let motion = 0, dark = 0, bright = 0, sum = 0, gradient = 0, laplace = 0;
    for (let j = 0; j < size; j++) {
      const p = a[j];
      sum += p;
      dark += p <= 15;
      bright += p >= 240;
      motion += Math.abs(p - prev[j]);
      if (j < width || j >= size-width || j%width === 0 || j%width === width-1) continue;
      gradient += Math.abs(p-a[j-1]) + Math.abs(p-a[j-width]);
      laplace += Math.abs(4*p-a[j-1]-a[j+1]-a[j-width]-a[j+width]);
    }
    const detail = gradient / (2*(width-2)*(height-2));
    const underexposure = Math.max(dark/size, unit((55-sum/size)/40));
    const overexposure = Math.max(bright/size, unit((sum/size-200)/40));
    const lowDetail = unit(1-detail/5);
    // Broad edges have less curvature per unit contrast than crisp edges.
    const blur = gradient ? unit(1-laplace/gradient) : 0;
    result.underexposure += underexposure;
    result.overexposure += overexposure;
    result.lowDetail += lowDetail;
    result.blur += blur;
    result.score += (Math.min(32, motion/size) + detail) * (1-underexposure) *
      (1-overexposure) * (1-lowDetail) * (1-.7*blur);
  }
  if (frames.length) for (const key of Object.keys(result)) result[key] /= frames.length;
  return result;
}

export const scoreFrames = frames => shotQuality(frames).score;

// Three exposure-normalized 8x6 thumbnails per shot.
export function fingerprint(frames) {
  return [.2,.5,.8].flatMap(t => {
    const f = frames[Math.floor(t*frames.length)], cells = Array(48).fill(0);
    for (let y=0; y<height; y++) for (let x=0; x<width; x++)
      cells[Math.floor(y/9)*8+Math.floor(x/12)] += f[y*width+x]/108;
    const mean = cells.reduce((a,b) => a+b,0)/cells.length;
    return cells.map(v => v-mean);
  });
}

export function similar(a,b) {
  if (!a || !b) return false;
  let delta = 0;
  for (let i=0; i<a.length; i++) {
    delta += Math.abs(a[i]-b[i]);
    if (delta >= 12*a.length) return false;
  }
  return true;
}

export function diverseShots(pool, count) {
  const ranked = pool.filter(c => c.score > 1).sort((a,b) => b.score-a.score);
  const selected = [], used = new Map(), repeats = new Map();
  for (const gap of [2, 1]) {
    while (selected.length < count) {
      let best, value = -Infinity;
      for (const c of ranked) {
        const n = used.get(c.source) ?? 0;
        const score = c.score * .35 ** (repeats.get(c) ?? 0) / (1 + n * .16);
        if (score <= value || selected.some(s => s.source === c.source &&
          Math.abs(s.start-c.start) < gap*(c.end-c.start)-1e-6)) continue;
        best = c; value = score;
      }
      if (!best) break;
      selected.push({ ...best, repeatPenalty: 1 - .35 ** (repeats.get(best) ?? 0), selectionScore: value });
      for (const c of ranked) if (similar(best.signature, c.signature)) repeats.set(c, (repeats.get(c) ?? 0)+1);
      used.set(best.source, (used.get(best.source) ?? 0)+1);
    }
  }
  if (selected.length !== count) throw new Error("Insufficient usable shots after quality filtering");
  return selected;
}

export async function highlights({ sources, seconds = 60, shotSeconds = 5, transition = 0, autoFrame = false, diverse = false }) {
  if (transition >= shotSeconds / 2) throw new Error("Transition must be shorter than half a shot");
  const count = Math.max(1, Math.ceil((seconds - transition) / (shotSeconds - transition)));
  if (count > 100) throw new Error("Use longer shots (maximum 100 shots)");
  const length = (seconds + (count - 1) * transition) / count;
  if (count > 1 && length <= 2 * transition) throw new Error("Shorten the transition");
  const candidates = [];
  for (const [source, file] of sources.entries()) {
    const { path, duration, video } = await probe(file);
    if (!video) throw new Error("No video in " + file);
    const frames = await sample(path, 0, duration);
    for (let n = 0; (n + 1) * length <= duration + 1e-6; n++) {
      const start = n * length, end = (n + 1) * length;
      const window = frames.slice(Math.floor(start * hz), Math.ceil(end * hz));
      if (!window.length) continue;
      const quality = shotQuality(window);
      candidates.push({ source, start, end, quality, score: quality.score,
        signature: diverse ? fingerprint(window) : undefined });
    }
  }
  if (candidates.length < count)
    throw new Error(`Need ${count} full shots of ${length.toFixed(2)}s, found ${candidates.length}. Add footage or shorten the target.`);
  const chosen = (diverse ? diverseShots(candidates, count) : candidates.sort((a, b) => b.score - a.score).slice(0, count))
    .sort((a, b) => a.source - b.source || a.start - b.start);
  return { seconds, transition, ...(diverse ? { signatures: chosen.map(c => c.signature),
    quality: chosen.map(({ quality, repeatPenalty, selectionScore }) => ({ ...quality, repeatPenalty, selectionScore })) } : {}),
    segments: chosen.map(c => ({ clip: c.source, in: c.start, out: c.end })), scores: chosen.map(c => c.score),
    shots: chosen.map(c => ({ file: sources[c.source], in: c.start, out: c.end, ...(autoFrame ? { follow: "motion" } : {}) })) };
}

// A moving region is often useful for a crop, but a full-frame flash or pan is not.
export function motionPath(frames) {
  let x = 0.5, y = 0.5;
  return frames.map((f, index) => {
    const prev = frames[index - 1] ?? f;
    let dx = 0, dy = 0, count = 0;
    for (let j = 0; j < f.length; j++) {
      if (Math.abs(f[j] - prev[j]) < 22) continue;
      dx += j % width;
      dy += Math.floor(j / width);
      count++;
    }
    if (count >= 8 && count < size / 2) {
      x += 0.45 * (dx / count / width - x);
      y += 0.45 * (dy / count / height - y);
    }
    return { at: index / hz, x, y };
  });
}

// Track a user-selected textured patch. Hold the last reliable position on loss.
export async function trackPatch(path, start, duration, target) {
  const frames = await sample(path, start, duration);
  if (target === "motion") return motionPath(frames);
  const { x, y } = target;
  const clamp = (v, max) => Math.min(max - 4, Math.max(3, Math.round(v)));
  let cx = clamp(width * x, width), cy = clamp(height * y, height);
  const origin = cy * width + cx;
  const offsets = Array.from({ length: 49 }, (_, i) => (Math.floor(i / 7) - 3) * width + i % 7 - 3);
  const patch = offsets.map(d => frames[0][origin + d]);
  if (Math.max(...patch) - Math.min(...patch) < 15) throw new Error("Choose a more textured tracking point");
  return frames.map((f, index) => {
    let best = Infinity, bx = cx, by = cy;
    for (let j = Math.max(3, cy - 5); j <= Math.min(height - 4, cy + 5); j++) {
      for (let i = Math.max(3, cx - 8); i <= Math.min(width - 4, cx + 8); i++) {
        let cost = Math.abs(i - cx) + Math.abs(j - cy);
        for (let k = 0; k < offsets.length; k++)
          cost += Math.abs(f[j * width + i + offsets[k]] - patch[k]) / offsets.length;
        if (cost < best) { best = cost; bx = i; by = j; }
      }
    }
    if (best < 45) { cx = bx; cy = by; }
    return { at: index / hz, x: cx / width, y: cy / height, lost: best >= 45 };
  });
}
