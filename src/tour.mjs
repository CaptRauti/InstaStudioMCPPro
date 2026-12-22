import { basename, join, dirname, extname } from "node:path";
import { existsSync } from "node:fs";
import { highlights, probe } from "./highlights.mjs";

// Plan only. Proxy timestamps are useful for selection, not final output.
export async function tourPlan({ sources, seconds = 180, shotSeconds = 6, transition = 0.4, reelSeconds = 30 }) {
  const flat = [], pending = [];
  for (const file of new Set(sources)) {
    if (/\.insv$/i.test(file)) { pending.push({ file, reason: "Requires stitching and reframing" }); continue; }
    if (!/\.mp4$/i.test(file)) throw new Error("Expected original MP4 or INSV");
    const source = await probe(file);
    if (!source.video || !Number.isFinite(source.duration)) throw new Error("Invalid source: " + file);
    const stem = basename(file, extname(file));
    const proxy = join(dirname(file), stem.replace(/^VID_/, "LRV_") + ".lrv");
    let analysis = source.path;
    if (stem.startsWith("VID_") && existsSync(proxy)) {
      const p = await probe(proxy);
      if (p.video && Math.abs(p.duration - source.duration) < 0.1) analysis = p.path;
    }
    flat.push({ file: source.path, analysis, duration: source.duration, timestamp: stem.match(/\d{8}_\d{6}/)?.[0] ?? stem });
  }
  flat.sort((a,b) => a.timestamp.localeCompare(b.timestamp));
  const main = await highlights({ sources: flat.map(f => f.analysis), seconds, shotSeconds, transition });
  const shots = main.segments.map(s => ({ file: flat[s.clip].file, in: s.in, out: Math.min(s.out, flat[s.clip].duration) }));
  if (shots.some((s,i) => s.out !== main.segments[i].out)) throw new Error("Proxy interval exceeds original");
  const maxLength = Math.min(3.5, ...shots.map(s => s.out - s.in));
  const count = Math.ceil((reelSeconds - transition) / (maxLength - transition) - 1e-9);
  if (count < 1 || count > shots.length) throw new Error("Not enough distinct shots for reel");
  const length = (reelSeconds + (count - 1) * transition) / count;
  if (length <= 2 * transition || shots.some(s => s.out - s.in < length - 1e-6)) throw new Error("Adjust reel length or transition");
  const reel = shots.map((s,i) => ({ ...s, i })).sort((a,b) => main.scores[b.i] - main.scores[a.i])
    .slice(0,count).sort((a,b) => a.i - b.i).map(s => {
      const start = (s.in + s.out - length) / 2;
      return { file: s.file, in: start, out: start + length };
    });
  return { pending, proxyCount: flat.filter(f => f.file !== f.analysis).length,
    basis: "Motion, exposure and detail; camera clocks not synchronized. Review scene choice and vertical crops.",
    youtube: { shots, height: "2160", transition, aspect: "16:9" },
    reel: { shots: reel, height: "1080", transition, aspect: "9:16" } };
}
