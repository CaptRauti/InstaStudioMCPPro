import { z } from "zod";
import { resolve } from "node:path";
import { probe } from "./highlights.mjs";

const path = z.string().min(1);
const time = z.number().finite().nonnegative();
const shot = z.object({ file:path, in:time, out:time, speed:z.number().min(.8).max(1.25), volume:time, follow:z.literal("motion").optional() });
export const timelineSchema = z.object({
  fps:z.number().int().min(24).max(60).default(30), music:path.optional(),
  flat:z.array(z.object({ file:path.regex(/\.mp4$/i), proxy:path.regex(/\.lrv$/i) })).max(100),
  views:z.array(z.object({ original:path.regex(/\.insv$/i), file:path.regex(/\.mp4$/i), start:time })).max(12).default([]),
  plans:z.array(z.object({ aspect:z.enum(["16:9","9:16"]), seconds:time.max(600), transition:time.max(1),
    cuts:z.array(time).max(59), shots:z.array(shot).min(1).max(60) })).min(1).max(2)
});

// Core cuts are contiguous; overlap belongs to the preview, not to Studio trims.
export async function timelinePlan(input) {
  const { fps, flat, views, plans, music } = timelineSchema.parse(input);
  const sources = new Map(), cache = new Map();
  const key = file => resolve(file).replaceAll('\\','/');
  function add(proxy, original, offset, spherical) {
    if (sources.has(key(proxy))) throw new Error("Ambiguous preview mapping");
    sources.set(key(proxy), { original:key(original), offset, spherical });
  }
  for (const f of flat) add(f.proxy,f.file,0,false);
  for (const v of views) add(v.file,v.original,v.start,true);
  async function inspect(file) {
    if (!cache.has(file)) cache.set(file,await probe(file));
    return cache.get(file);
  }
  if (music && !(await inspect(music)).audio) throw new Error("Music has no audio");
  const frame = t => Math.round(t*fps), timelines = [];
  for (const p of plans) {
    if (p.cuts.length !== p.shots.length-1) throw new Error("Cut count mismatch");
    const edges = [0,...p.cuts,p.seconds], clips = [];
    for (const [i,s] of p.shots.entries()) {
      const src = sources.get(key(s.file));
      if (!src) throw new Error(`Missing mapping for ${s.file}`);
      const left = i ? p.transition/2 : 0, right = i<p.cuts.length ? p.transition/2 : 0;
      const length = edges[i+1]-edges[i];
      if (length <= left+right || Math.abs((s.out-s.in)/s.speed-length-left-right)>1e-5)
        throw new Error(`Invalid cut timing at shot ${i+1}`);
      const original = await inspect(src.original), preview = await inspect(key(s.file));
      if (!original.video || !preview.video || !Number.isFinite(original.duration+preview.duration) ||
          s.out > preview.duration+.001 || src.offset+s.out > original.duration+.001)
        throw new Error(`Invalid source range at shot ${i+1}`);
      const startFrame = frame(edges[i]), frames = frame(edges[i+1])-startFrame;
      const sourceIn = frame(src.offset+s.in+left*s.speed), sourceOut = frame(src.offset+s.out-right*s.speed);
      if (frames<1 || sourceOut<=sourceIn) throw new Error("Empty frame range");
      clips.push({ url:src.original, startFrame, frames, sourceIn, sourceOut, speed:s.speed,
        previewRange:[src.offset+s.in,src.offset+s.out], gain:s.volume, hasAudio:original.audio,
        framing:src.spherical ? "requires-spherical-keyframes" : s.follow ?? "flat" });
    }
    timelines.push({ aspect:p.aspect, frames:frame(p.seconds), clips,
      transitions:p.transition ? p.cuts.map(t => ({ centerFrame:frame(t), frames:frame(p.transition) })) : [] });
  }
  return { kind:"edit-plan", nativeProject:false, fps, frameUnits:"timeline fps, end exclusive", music:music ? key(music) : null,
    unverified:["camera synchronization", "preview identity", "Studio retiming, transitions, framing and audio"], timelines };
}
