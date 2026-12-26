import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { z } from "zod";
import { lstat, mkdtemp, writeFile, rm, link } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { highlights, mediaCommand, probe, renderContext, trackPatch } from "./highlights.mjs";

const file = z.string().min(1);
// Windows FFmpeg builds may lack a working Fontconfig configuration.
const fontPath = join(process.env.SystemRoot || "C:/Windows", "Fonts", "arial.ttf");
const fontOption = process.platform === "win32" && existsSync(fontPath)
  ? `fontfile='${fontPath.replaceAll("\\", "/").replace(":", "\\:")}':` : "";
const time = z.number().finite().nonnegative();
const speed = z.number().min(0.25).max(4);
const gain = z.number().min(0).max(1);
export const selection = z.object({
  sources: z.array(file).min(1).max(50), seconds: z.number().min(1).max(3600).default(60),
  autoFrame: z.boolean().default(false),
  shotSeconds: z.number().min(1).max(60).default(5),
}).strict();
const shot = z.object({
  file, in: time, out: time, speed: speed.default(1), endSpeed: speed.optional(),
  volume: gain.default(1), follow: z.union([z.literal("motion"), z.object({ x: gain, y: gain }).strict()]).optional()
    .describe("Track a normalized point or the moving region using a 1.5x crop"),
}).strict();
const job = z.object({
  output: file.regex(/\.mp4$/i), shots: z.array(shot).min(1).max(100).optional(),
  auto: selection.optional(), transition: time.max(5).default(0),
  autoGrade: z.boolean().default(false),
  music: file.optional(), musicVolume: gain.default(0.2), fade: time.default(0),
  captions: z.array(z.object({ text: z.string().min(1).max(500), in: time, out: time,
    position: z.enum(["title", "subtitle"]).default("subtitle") }).strict()).max(300).default([]),
  height: z.enum(["360", "720", "1080", "2160"]).default("1080"),
  aspect: z.enum(["16:9", "9:16"]).default("16:9").describe("For vertical video height sets the short side; center crop to fill"),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).default(30),
  crf: z.number().int().min(0).max(40).default(18),
}).strict();
export const batch = z.array(job).min(1).max(20);

// Rate varies linearly over source time. Integrate dt/rate for output timestamps.
export function elapsed(t, rate, slope) {
  return Math.abs(slope) < 1e-8 ? t / rate : Math.log1p(t * slope / rate) / slope;
}

function tempo(rate) {
  if (rate < 0.5) return "atempo=0.5,atempo=" + rate * 2;
  if (rate > 2) return "atempo=2,atempo=" + rate / 2;
  return "atempo=" + rate;
}

// Approximate the continuous video ramp with synchronized pitch-preserving audio intervals.
function sound(graph, i, s, duration, slope, length, audio) {
  const format = "aformat=sample_rates=48000:channel_layouts=stereo";
  if (!audio || !s.volume) {
    graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${length}[a${i}]`);
    return;
  }
  const n = Math.abs(slope) < 1e-8 ? 1 : Math.min(32, Math.max(1, Math.floor(duration / 0.25)));
  const label = j => `[part${i}_${j}]`;
  const parts = Array.from({ length: n }, (_, j) => label(j));
  graph.push(`[${i}:a:0]${format},asetpts=PTS-STARTPTS,asplit=${n}${parts.join("")}`);
  const result = parts.map((p, j) => {
    const start = j * duration / n, end = (j + 1) * duration / n;
    const target = elapsed(end, s.speed, slope) - elapsed(start, s.speed, slope);
    const out = `[rate${i}_${j}]`;
    graph.push(`${p}atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS,${tempo((end - start) / target)},apad,atrim=duration=${target}${out}`);
    return out;
  });
  graph.push(`${result.join("")}concat=n=${n}:v=0:a=1,volume=${s.volume},atrim=duration=${length}[a${i}]`);
}

async function cropFilter(info, s, i, dir, warnings) {
  if (!s.follow) return "";
  const points = await trackPatch(info.path, s.in, s.out - s.in, s.follow);
  const lost = points.filter(p => p.lost).length;
  if (lost) warnings.push(`Shot ${i}: held position for ${lost} of ${points.length} tracking samples`);
  const pos = (axis, coordinate) => `max(0,min(i${axis}-o${axis},i${axis}*${coordinate}-o${axis}/2))`;
  const commands = points.map(p =>
    `${p.at} crop@c${i} x '${pos("w", p.x)}', crop@c${i} y '${pos("h", p.y)}';`);
  await writeFile(join(dir, `track${i}.txt`), commands.join("\n"));
  return `sendcmd=f=track${i}.txt,crop@c${i}=trunc(iw/3)*2:trunc(ih/3)*2,`;
}

async function grade(path, start, duration) {
  const gray = await mediaCommand("ffmpeg", ["-nostdin", "-ss", String(start), "-t", String(duration),
    "-protocol_whitelist", "file", "-i", path, "-an", "-vf", "fps=3,scale=96:54,format=gray", "-frames:v", "30", "-f", "rawvideo", "pipe:1"]);
  if (!gray.length) return "";
  gray.sort();
  const median = gray[Math.floor(gray.length/2)];
  const lift = Math.max(-8, Math.min(8, (122-median)*.25));
  const contrast = Math.max(.94, Math.min(1.08, 205/Math.max(1, gray[Math.floor(gray.length*.97)]-gray[Math.floor(gray.length*.03)])));
  return `eq=brightness=${lift/255}:contrast=${contrast}:saturation=1.04,`;
}

async function render(config, dir) {
  const { transition, fps, fade, captions, music, musicVolume, crf } = config;
  if (!!config.auto === !!config.shots) throw new Error("Provide either auto or shots");
  if (await lstat(config.output).catch(e => {
    if (e.code !== "ENOENT") throw e;
  })) throw new Error("Output already exists");
  const shots = config.shots ?? (await highlights({ ...config.auto, transition })).shots.map(s => shot.parse(s));
  const short = Number(config.height), long = short * 16 / 9;
  const vertical = config.aspect === "9:16";
  const [width, height] = vertical ? [short, long] : [long, short];
  const fit = vertical ? `increase:force_divisible_by=2,crop=${width}:${height}`
    : `decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
  const args = ["-nostdin", "-filter_complex_threads", "1"], graph = [], warnings = [];
  let total = 0, v = "[v0]", a = "[a0]";
  for (const [i, s] of shots.entries()) {
    const info = await probe(s.file);
    if (!info.video || !Number.isFinite(info.duration) || s.in >= s.out || s.out > info.duration + 0.001)
      throw new Error("Invalid video interval for shot " + i);
    const duration = s.out - s.in;
    const slope = ((s.endSpeed ?? s.speed) - s.speed) / duration;
    const length = elapsed(duration, s.speed, slope);
    if (length < 1 / fps || (shots.length > 1 && length <= transition * (i && i < shots.length - 1 ? 2 : 1)))
      throw new Error("Shot too short for frame rate or transition");
    args.push("-ss", String(s.in), "-t", String(duration), "-protocol_whitelist", "file", "-threads", "2", "-i", info.path);
    const crop = await cropFilter(info, s, i, dir, warnings);
    const balance = config.autoGrade ? await grade(info.path, s.in, duration) : "";
    const pts = Math.abs(slope) < 1e-8 ? `PTS/${s.speed}` : `log(1+T*(${slope})/${s.speed})/(${slope})/TB`;
    graph.push(`[${i}:v:0]settb=AVTB,setpts=PTS-STARTPTS,${crop}setpts=${pts},fps=${fps},` +
      `scale=${width}:${height}:force_original_aspect_ratio=${fit},setsar=1,` +
      `format=yuv420p,${balance}tpad=stop_mode=clone:stop_duration=1,trim=duration=${length},settb=AVTB[v${i}]`);
    sound(graph, i, s, duration, slope, length, info.audio);
    if (i) {
      if (transition) {
        graph.push(`${v}[v${i}]xfade=transition=fade:duration=${transition}:offset=${total - transition}[mixv${i}]`);
        graph.push(`${a}[a${i}]acrossfade=d=${transition}[mixa${i}]`);
      } else {
        graph.push(`${v}${a}[v${i}][a${i}]concat=n=2:v=1:a=1[mixv${i}][mixa${i}]`);
      }
      total -= transition;
      v = `[mixv${i}]`; a = `[mixa${i}]`;
    }
    total += length;
  }
  if (music) {
    const track = await probe(music);
    if (!track.audio) throw new Error("No audio in music file");
    args.push("-stream_loop", "-1", "-protocol_whitelist", "file", "-i", track.path);
    graph.push(`[${shots.length}:a:0]atrim=duration=${total},volume=${musicVolume}[bgm]`,
      `${a}[bgm]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97:latency=1[music]`);
    a = "[music]";
  }
  if (fade > total / 2) throw new Error("Audio fade too long");
  if (fade) {
    graph.push(`${a}afade=t=in:d=${fade},afade=t=out:st=${total - fade}:d=${fade}[faded]`);
    a = "[faded]";
  }
  for (const [i, c] of captions.entries()) {
    if (c.in >= c.out || c.out > total + 1e-6) throw new Error("Caption outside output timeline");
    await writeFile(join(dir, `caption${i}.txt`), c.text);
    const title = c.position === "title";
    graph.push(`${v}drawtext=${fontOption}textfile=caption${i}.txt:expansion=none:fontcolor=white:fontsize=${Math.round(height / (title ? 13 : 22))}` +
      `:box=1:boxcolor=black@0.55:boxborderw=6:x=(w-text_w)/2:y=${title ? "(h-text_h)/2" : "h*0.9-text_h"}:enable='gte(t,${c.in})*lt(t,${c.out})'[caption${i}]`);
    v = `[caption${i}]`;
  }
  const target = join(dir, "render.mp4");
  await writeFile(join(dir, "graph.txt"), graph.join(";\n"));
  await mediaCommand("ffmpeg", [...args, "-/filter_complex", "graph.txt", "-map", v, "-map", a,
    "-c:v", "libx264", "-threads", "4", "-preset", "veryfast", "-crf", String(crf), "-pix_fmt", "yuv420p",
    "-map_metadata", "-1", "-map_chapters", "-1", "-r", String(fps), "-c:a", "aac", "-b:a", "192k", "-t", String(total), "-movflags", "+faststart", target], dir);
  const result = await probe(target);
  if (!Number.isFinite(result.audioSeconds) || Math.abs(result.audioSeconds - total) > 0.1 ||
      result.video?.codec_name !== "h264" || result.video?.width !== width || result.video.height !== height ||
      !Number.isFinite(result.duration) || Math.abs(result.duration - total) > 2 / fps)
    throw new Error(`Verification failed: expected ${total}s at ${width}x${height}, got ${result.duration}s`);
  // Publish only verified outputs, never replace an existing file.
  renderContext.getStore()?.signal.throwIfAborted();
  await link(target, resolve(config.output));
  return { ok: true, output: config.output, seconds: result.duration, width, height, shots, warnings };
}

export async function renderBatch({ jobs }, results = []) {
  for (const config of batch.parse(jobs)) {
    if (renderContext.getStore()?.signal.aborted) break;
    let dir;
    try {
      dir = await mkdtemp(join(dirname(resolve(config.output)), ".montage-"));
      results.push(await render(config, dir));
    } catch (e) {
      results.push({ ok: false, output: config.output, error: e.message });
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }
  return { ok: results.length === jobs.length && results.every(r => r.ok), results };
}

// Process-local jobs keep the same stdio server responsive during long UHD renders.
const runs = new Map();
export function startMontage({ jobs, background }) {
  if (!background) return renderBatch({ jobs });
  if ([...runs.values()].some(r => r.state === "running"))
    throw new Error("A background batch is already running");
  if (runs.size >= 10) runs.delete(runs.keys().next().value);
  const id = randomUUID();
  const controller = new AbortController();
  const run = { id, controller, state: "running", total: jobs.length, results: [] };
  runs.set(id, run);
  renderContext.run(controller, () => renderBatch({ jobs }, run.results)).then(result => {
    run.state = controller.signal.aborted ? "cancelled" : result.ok ? "done" : "failed";
  }).catch(e => { run.state = "failed"; run.error = e.message; });
  return { id, state: run.state };
}

export function montageStatus({ id, cancel }) {
  const run = runs.get(id);
  if (!run) throw new Error("Unknown batch in this server session");
  if (cancel && run.state === "running") run.controller.abort();
  const { controller, ...status } = run;
  return { ...status, cancelling: controller.signal.aborted && run.state === "running" };
}
