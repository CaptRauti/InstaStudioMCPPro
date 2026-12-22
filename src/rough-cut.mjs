import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { clipLength, relayout, repointDeepTrack } from "./project.mjs";
import { addKeyframe, toRadians } from "./keyframes.mjs";
import { saveSet } from "./safe-save.mjs";

const frame = n => Number.isSafeInteger(n) && n >= 0;

// IDs must survive the second planning pass when applying a preview.
function editId(...parts) {
  const b = createHash("sha256").update(JSON.stringify(parts)).digest();
  b[6] = (b[6] & 15) | 0x80;
  b[8] = (b[8] & 63) | 0x80;
  return b.toString("hex").slice(0, 32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
}

function styleSegment(c, segment, toFrame, data) {
  for (const [key, field] of [["volume", "Volume"], ["fadeIn", "FadeIn"], ["fadeOut", "FadeOut"]]) {
    const value = segment[key];
    if (value === undefined) continue;
    const a = c.audio_setting;
    const max = field === "Volume" ? 100 : a?.["max" + field];
    if (!a?.supportAudio || a.audioDetached || !Number.isFinite(a["current" + field]) ||
        !frame(value) || !Number.isFinite(max) || value > max)
      throw new Error("Unsupported audio field or value: " + key);
    a["current" + field] = value;
  }
  if (segment.audioDenoise !== undefined) {
    const a = c.audio_setting;
    if (typeof segment.audioDenoise !== "boolean" || a?.supportAudio !== true ||
        a.audioDetached !== false || a.supportDenoise !== true || typeof a.enableDenoise !== "boolean")
      throw new Error("Unsupported or detached audio denoising");
    if (segment.audioDenoise && (!Number.isInteger(a.currentDenoiseType) ||
        !Array.isArray(a.supportDenoiseTypes) || !a.supportDenoiseTypes.includes(a.currentDenoiseType)))
      throw new Error("Unsupported audio denoise mode");
    a.enableDenoise = segment.audioDenoise;
  }
  if (!segment.camera?.length) return;
  if (data.isPanoramic || data.aspectRatio === "2:1")
    throw new Error("Use a flat output for camera moves");
  let last = -1;
  for (const point of segment.camera) {
    const time = toFrame(point.at);
    if (time <= last || time >= clipLength(c)) throw new Error("Camera times must increase within the segment");
    addKeyframe(c, { time, name: editId(c.id, time),
      pan: toRadians(point.pan), tilt: toRadians(point.tilt) });
    last = time;
  }
}

// Work on a copy: even a late validation failure must leave the input intact.
export function planCut(project, { cuts = [], order, segments, unit = "frames", range } = {}) {
  const data = structuredClone(project);
  const { tracks, fps, frames } = data;
  if (!Array.isArray(tracks) || !Number.isFinite(fps) || fps <= 0 || !frame(frames))
    throw new Error("Expected an .insproj with tracks, frames and positive fps");
  const video = tracks.filter(t => t.type === 0);
  const main = video[0];
  if (video.length !== 1 || !main.clips?.length || main.locked)
    throw new Error("Expected one unlocked, populated video track");
  const timedExtras = t => t.transitions?.length || t.text_clips?.length ||
    t.sticker_clips?.length || t.bgm_clip?.length;
  if (timedExtras(data) || tracks.some(t => (t !== main && t.clips?.length) || timedExtras(t)))
    throw new Error("Cut before adding transitions, text, stickers, audio or overlays");
  const clips = main.clips;
  if (segments && (!segments.length || order || cuts.length))
    throw new Error("Use segments alone instead of cuts/order");
  const indices = segments?.map(s => s.clip) ?? order ?? clips.map((_, i) => i);
  if ((!segments && (indices.length !== clips.length || new Set(indices).size !== clips.length)) ||
      indices.some(i => !frame(i) || i >= clips.length))
    throw new Error("Order must contain each original clip index exactly once");
  const toFrame = n => {
    const value = unit === "seconds" ? Math.round(n * fps) : n;
    if (!Number.isFinite(n) || n < 0 || !frame(value)) throw new Error("Invalid frame or time");
    return value;
  };
  const edits = new Map();
  for (const cut of cuts) {
    if (!frame(cut.clip) || !clips[cut.clip] || edits.has(cut.clip))
      throw new Error("Unknown or duplicate clip index");
    edits.set(cut.clip, cut);
  }
  const used = new Set();
  const ids = new Set(clips.map(c => c.id));
  main.clips = indices.map((i, position) => {
    const segment = segments?.[position];
    const c = structuredClone(clips[i]);
    if (segment && (c.deep_track?.deep_track_list?.length || c.deep_track?.cache_path ||
        c.deep_track?.original_clip_id || c.key_frame_track?.node_list?.length))
      throw new Error("Assemble segments before tracking or keyframing");
    if (used.has(i)) {
      if (!c.id || (c.deep_track && (!data.projectPath || !data.name)))
        throw new Error("Missing clip ID or project path for copy");
      c.id = editId(data.id, c.id, position, segment);
      if (ids.has(c.id)) throw new Error("Duplicate generated clip ID");
      ids.add(c.id);
      repointDeepTrack(c, data);
    }
    used.add(i);
    const total = c.source_total_frames ?? c.sourceFrames;
    if (!frame(total) || (c.sourceFrames != null && c.sourceFrames !== total) ||
        c.has_set_play_rate_manually || Object.keys(c.play_rate_track ?? {}).length)
      throw new Error(`Clip ${i}: ambiguous length or speed changes`);
    if (segment && (segment.in === undefined) !== (segment.out === undefined))
      throw new Error("Supply both in and out");
    const cut = segment?.in !== undefined ? segment : edits.get(i);
    if (cut) {
      if (c.key_frame_track?.node_list?.length)
        throw new Error(`Clip ${i}: trim before adding keyframes`);
      c.leftTrim = toFrame(cut.in);
      c.rightTrim = total - toFrame(cut.out);
    }
    if (!frame(c.leftTrim ?? 0) || !frame(c.rightTrim ?? 0) || !clipLength(c))
      throw new Error(`Clip ${i}: expected 0 <= in < out <= ${total} frames`);
    if (segment) styleSegment(c, segment, toFrame, data);
    return c;
  });
  relayout(data);
  const start = project.markTrimIn ?? 0;
  const end = project.markTrimEnd ?? frames;
  if (range) {
    data.markTrimIn = toFrame(range.in);
    data.markTrimEnd = toFrame(range.out);
  } else if (start !== 0 || end !== frames) {
    data.markTrimIn = start;
    data.markTrimEnd = end;
  }
  if (!frame(data.frames) || !frame(data.markTrimIn) || !frame(data.markTrimEnd) ||
      data.markTrimIn >= data.markTrimEnd || data.markTrimEnd > data.frames)
    throw new Error("Export markers outside new timeline. Specify a valid range.");
  const timeline = main.clips.map((c, i) => ({
    originalClip: indices[i], id: c.id, settings: segments?.[i], name: c.name, startFrame: c.startFrame,
    inFrame: c.leftTrim ?? 0, outFrame: (c.source_total_frames ?? c.sourceFrames) - (c.rightTrim ?? 0),
    durationFrames: clipLength(c),
    audio: structuredClone(c.audio_setting ?? null),
  }));
  return { data, summary: { omittedClips: clips.flatMap((_, i) => used.has(i) ? [] : [i]), fps, previousFrames: frames, frames: data.frames,
    seconds: data.frames / fps, exportFrames: [data.markTrimIn, data.markTrimEnd], timeline } };
}

export async function roughCut({ path, applyToken, ...options }) {
  if (!/\.insproj$/i.test(path)) throw new Error("Expected an .insproj file");
  const original = await readFile(path);
  const { data, summary } = planCut(JSON.parse(original), options);
  const output = JSON.stringify(data, null, 4);
  const token = createHash("sha256").update(path).update(original).update(output).digest("hex");
  if (applyToken === undefined) return { dryRun: true, ...summary, applyToken: token };
  if (applyToken !== token) throw new Error("Project or edit changed. Preview again.");
  // Keep the existing album: omitted clips remain available in the media library.
  const [backup] = saveSet([{file:path, text:output, expected:original}], {uniqueBackup:true});
  return { dryRun: false, ...summary, backup };
}
