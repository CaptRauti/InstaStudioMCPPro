import { readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { probe, highlights, diverseShots } from "./highlights.mjs";
import { tourPreview } from "./tour-preview.mjs";

const path = z.string().min(1);
export const directorSchema = z.object({
  folders: z.array(path).min(1).max(10), date: z.string().regex(/^\d{8}$/),
  from: z.string().regex(/^([01]\d|2[0-3])[0-5]\d[0-5]\d$/).default("000000"),
  landscape: path, portrait: path, music: path.optional(),
  views: z.array(z.object({ original: path, file: path.regex(/\.mp4$/i), start: z.number().nonnegative() }).strict()).max(12).default([]),
  seconds: z.number().int().min(12).max(300).default(180),
  reelSeconds: z.number().int().min(4).max(90).default(30),
  render: z.boolean().default(false), background: z.boolean().default(false)
}).strict();

export function insertViews(shots, views) {
  if (views.length && views.length >= shots.length) throw new Error("Leave at least one flat shot");
  function clock(file, offset) {
    const [,h,m,s] = /(?:VID|LRV)_\d{8}_(\d\d)(\d\d)(\d\d)_/i.exec(file.split(/[\\/]/).pop());
    return Number(h)*3600 + Number(m)*60 + Number(s) + offset;
  }
  const items = shots.map(shot => ({ shot, time: clock(shot.file, shot.in) }));
  for (const v of views) {
    const time = clock(v.original, v.start);
    const nearest = items.filter(x => !x.view).sort((a,b) => Math.abs(a.time-time)-Math.abs(b.time-time))[0];
    const duration = Math.min(v.duration, nearest.shot.out-nearest.shot.in);
    if (duration < .9*(nearest.shot.out-nearest.shot.in)) throw new Error("View too short for cut");
    Object.assign(nearest, { time, view:true, shot:{ file:v.file, in:0, out:duration } });
  }
  return items.sort((a,b) => a.time-b.time).map(x => x.shot);
}

export async function autoDirector(input) {
  const a = directorSchema.parse(input);
  const flat = [], pending = [], skipped = [], seen = new Set();
  for (const folder of new Set(await Promise.all(a.folders.map(f => realpath(f))))) {
    const entries = (await readdir(folder, { withFileTypes: true })).filter(e => e.isFile());
    const names = new Map(entries.map(e => [e.name.toLowerCase(), e.name]));
    for (const { name } of entries) {
      const m = /^VID_(\d{8})_(\d{6})_\d+(?:_\d+)?\.(mp4|insv)$/i.exec(name);
      if (!m || m[1] !== a.date || m[2] < a.from) continue;
      const file = join(folder, name);
      if (seen.has(file)) continue;
      seen.add(file);
      if (seen.size > 100) throw new Error("Narrow selection to 100 originals");
      if (/\.insv$/i.test(name)) { pending.push(file); continue; }
      const proxy = names.get(name.toLowerCase().replace(/^vid_/, "lrv_").replace(/\.mp4$/, ".lrv"));
      if (!proxy) { skipped.push({ file, reason: "No LRV" }); continue; }
      try {
        const original = await probe(file), p = await probe(join(folder, proxy));
        if (!original.video || !p.video || !Number.isFinite(original.duration+p.duration) ||
            Math.abs(original.duration-p.duration) > .1 || p.duration > 3600 || p.duration < 1)
          throw new Error("Duration or stream mismatch");
        flat.push({ file, proxy: p.path, time: m[2] });
      } catch (e) { skipped.push({ file, reason: e.message }); }
    }
  }
  flat.sort((a,b) => a.time.localeCompare(b.time) || a.file.localeCompare(b.file));
  if (!flat.length) throw new Error(`No compatible flat proxies; ${pending.length} INSV pending, ${skipped.length} skipped`);
  const transition = .2;
  const views = [];
  for (const v of a.views) {
    const original = await realpath(v.original), file = await realpath(v.file);
    if (!pending.includes(original) || !/\.mp4$/i.test(file) || views.some(x => x.file === file || x.original === original))
      throw new Error("Expected unique MP4 view and scanned INSV original");
    const source = await probe(original), clip = await probe(file);
    if (!source.video || !clip.video || !Number.isFinite(source.duration+clip.duration) ||
        clip.duration <= 0 || v.start + clip.duration > source.duration + .05)
      throw new Error("View outside original interval");
    views.push({ original, file, start:v.start, duration:clip.duration });
  }
  const main = await highlights({ sources: flat.map(f => f.proxy), seconds: a.seconds, shotSeconds: 6.2, transition, diverse: true });
  const pool = main.segments.map((s,i) => ({ source: s.clip, start: s.in, end: s.out, score: main.scores[i], signature: main.signatures[i] }));
  const count = Math.ceil(a.reelSeconds/4);
  if (count > pool.length) throw new Error("Shorten reel relative to main cut");
  const length = (a.reelSeconds + transition*(count-1))/count;
  const reel = diverseShots(pool,count).sort((a,b) => a.source-b.source || a.start-b.start).map(s => {
    if (length > s.end-s.start) throw new Error("Reel shot exceeds selection");
    const start = (s.start+s.end-length)/2;
    return { file: flat[s.source].proxy, in: start, out: start+length, follow: "motion" };
  });
  const targets = [{ output: resolve(a.landscape), shots: insertViews(main.shots, views), transition, seconds: a.seconds, aspect: "16:9" },
    { output: resolve(a.portrait), shots: insertViews(reel, []), transition, seconds: a.reelSeconds, aspect: "9:16" }];
  const preview = await tourPreview({ targets, music: a.music, render: a.render, background: a.background });
  const proxySelection = main.segments.map((segment, i) => ({ ...segment, ...main.quality[i] }));
  return { flat, views, proxySelection, pending: pending.filter(file => !views.some(v => v.original === file)), skipped, ...preview };
}
