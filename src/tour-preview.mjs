import { z } from "zod";
import { resolve } from "node:path";
import { lstat } from "node:fs/promises";
import { batch, startMontage } from "./montage.mjs";
import { analyzeRhythm } from "./rhythm.mjs";
import { probe } from "./highlights.mjs";

const clip = z.object({ file: z.string().regex(/\.(mp4|lrv)$/i), in: z.number().nonnegative(), out: z.number().positive(),
  follow: z.literal("motion").optional() }).strict();
const target = z.object({ output: z.string().regex(/\.mp4$/i), shots: z.array(clip).min(1).max(60),
  transition: z.number().min(0).max(1).default(0), aspect: z.enum(["16:9","9:16"]), seconds: z.number().min(4).max(600) }).strict();
export const previewSchema = z.object({ targets: z.array(target).min(1).max(2), music: z.string().min(1).optional(),
  render: z.boolean().default(false), background: z.boolean().default(false) }).strict();

// Align dissolve midpoints to the nearest pulse, keeping source boundaries fixed.
export function timing({ shots, transition, seconds }, rhythm) {
  const lengths = shots.map(s => s.out - s.in);
  if (lengths.some(n => n <= 0)) throw new Error("Invalid source interval");
  const scale = (seconds + transition * (shots.length - 1)) / lengths.reduce((a,b) => a+b, 0);
  let end = 0;
  const base = lengths.map(n => (end += scale*n-transition) + transition/2).slice(0,-1);
  const tryGrid = bpm => {
    const cuts = base.map(t => bpm ? rhythm.phase + Math.round((t-rhythm.phase)*bpm/60)*60/bpm : t);
    const timed = shots.map((s,i) => {
      const start = i ? cuts[i-1]-transition/2 : 0;
      const length = (i === cuts.length ? seconds : cuts[i]+transition/2)-start;
      if (length <= 2*transition || lengths[i]/length < .8 || lengths[i]/length > 1.25) return null;
      return { ...s, speed: lengths[i]/length, volume: .36 };
    });
    return timed.includes(null) ? null : { shots: timed, cuts, bpm: bpm || null };
  };
  const result = (rhythm?.bpm && tryGrid(rhythm.bpm)) || tryGrid(null);
  if (!result) throw new Error("Adjust target duration or transition to avoid extreme retiming");
  return result;
}

export async function tourPreview(input) {
  const { targets, music, render, background } = previewSchema.parse(input);
  const rhythm = music ? await analyzeRhythm({ music, seconds: Math.max(...targets.map(t => t.seconds)) }) : null;
  const used = new Set(), cache = new Map(), plans = [];
  for (const t of targets) {
    const output = resolve(t.output), key = output.toLowerCase();
    if (used.has(key) || await lstat(output).catch(e => { if (e.code !== "ENOENT") throw e; })) throw new Error("Duplicate or existing output");
    used.add(key);
    for (const s of t.shots) {
      if (!cache.has(s.file)) cache.set(s.file, await probe(s.file));
      const p = cache.get(s.file);
      if (!p.video || !Number.isFinite(p.duration) || s.out > p.duration + .001) throw new Error("Source interval exceeds video");
    }
    const grid = rhythm && (rhythm.duration >= t.seconds || (rhythm.bpm && Math.abs(rhythm.duration*rhythm.bpm/60 - Math.round(rhythm.duration*rhythm.bpm/60)) < .001));
    plans.push({ ...t, output, ...timing(t, grid ? rhythm : null) });
  }
  const jobs = batch.parse(plans.map(({ output, shots, transition, aspect }) => ({ output, shots, transition, aspect,
    height: "360", music, musicVolume: .72, fade: 1, autoGrade: true })));
  return { plans, rhythm, render: render ? await startMontage({jobs, background}) : null };
}
