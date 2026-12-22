import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { albumInfoFor, clipLength, projectPath, repointDeepTrack } from './project.mjs';

import { proposeNativeCrop } from './native-crop.mjs';
import { runAnalysis, setSphereStabilization } from './sphere-cut.mjs';

const local = z.string().refine(s => isAbsolute(s) && !/^[/\\]{2}/.test(s));
const render = local.refine(s => /\.mp4$/i.test(s));
const unit = z.number().min(0).max(1);
export const compositionSchema = z.object({project:local.refine(s=>/\.insproj$/i.test(s)),file:render,
  network:local.refine(s=>/\.prototxt$/i.test(s)).optional(), weights:local.refine(s=>/\.caffemodel$/i.test(s)).optional(),
  subjects:z.array(z.object({index:z.number().int().nonnegative(),kind:z.enum(['road','people']),
    anchor:z.tuple([unit,unit]).optional(),strength:unit.optional(),maxRate:z.number().min(0).max(4).optional()}).strict()).min(1).max(30),output:local.optional()}).strict();

export function composeView(clip,plan){
  const keys=clip.key_frame_track.node_list.filter(n=>n.node_type===0), rad=Math.PI/180;
  if(!keys.length || keys.some(k=>k.auto_fov || k.is_headtrack || ![k.pan,k.tilt,k.fov].every(Number.isFinite) ||
    k.fov<50*rad || k.fov>120*rad || Math.abs(k.tilt)>75*rad)) throw Error('Unsupported camera path');
  const zoom=Math.max(plan.fov*rad,50*rad-Math.min(...keys.map(k=>k.fov)));
  for(const k of keys){
    k.pan+=plan.pan*rad;
    k.tilt+=plan.tilt*rad;
    k.fov+=zoom;
    if(Math.abs(k.tilt)>75*rad) throw Error('Tilt out of range');
  }
  // Reduce the whole excursion around its midpoint, never clamp individual frames.
  for(const axis of ['pan','tilt','fov']){
    const center=keys[Math.floor(keys.length/2)][axis];
    let scale=1;
    for(let i=1;i<keys.length;i++){
      const step=Math.abs(keys[i][axis]-keys[i-1][axis]);
      if(step>Math.PI) throw Error('Expected unwrapped camera angles');
      if(step) scale=Math.min(scale,(plan.maxRate??4)*rad*(keys[i].time-keys[i-1].time)/30/step);
    }
    for(const k of keys) k[axis]=center+(k[axis]-center)*scale;
  }
  return zoom/rad;
}

export async function composition(input){
  const cfg=compositionSchema.parse(input);
  const p=JSON.parse(await readFile(cfg.project,'utf8'));
  const {video,ends}=feedbackTimeline(p);
  if(new Set(cfg.subjects.map(s=>s.index)).size!==cfg.subjects.length || cfg.subjects.some(s=>s.index>=ends.length)) throw Error('Invalid or duplicate shot');
  if(cfg.subjects.some(s=>s.kind==='people') && !(cfg.network && cfg.weights)) throw Error('People require MobileNet SSD files');
  const plans=await runAnalysis({...cfg,ends},'./adaptive_framing.py');
  for(const plan of plans) if(!plan.review){
    const {strength=1,maxRate=4}=cfg.subjects.find(s=>s.index===plan.index);
    plan.maxRate=maxRate;
    plan.tilt*=strength;
    plan.fov*=strength;
    plan.appliedFov=composeView(video.clips[plan.index],plan);
  }
  const result={plans,studioVerified:false};
  if(!cfg.output || plans.some(plan=>plan.review)) return result;
  const dir=resolve(cfg.output);
  if(!/^[\w-]+$/.test(basename(dir))) throw Error('Use a simple new draft directory');
  return {...result,draft:await publish(p,video,dir,cfg.project)};
}
export const adaptiveSchema = z.object({project:local.refine(s => /\.insproj$/i.test(s)),
  reference:render, standard:render, directionLock:render, output:local.optional()}).strict();

export function chooseCamera(a,b) {
  if (![a.jitter,b.jitter,a.overlap,b.overlap,a.foreground,b.foreground].every(Number.isFinite) ||
      Math.max(a.overlap,b.overlap)<.12) return {mode:null,review:true};
  const lock = b.jitter < .85*a.jitter && b.overlap >= .85*a.overlap &&
    (b.foreground <= a.foreground+.1 || b.overlap > a.overlap+.3);
  const chosen = lock ? b : a;
  return {mode:lock?'directionLock':'standard', review:chosen.overlap<.2 || chosen.foreground>.7};
}

export async function adaptiveCamera(input) {
  const cfg = adaptiveSchema.parse(input);
  const paths = await Promise.all([cfg.reference,cfg.standard,cfg.directionLock].map(f=>realpath(f)));
  if (new Set(paths).size!==3) throw Error('Expected three distinct renders');
  const p = JSON.parse(await readFile(cfg.project,'utf8'));
  const {video,ends} = feedbackTimeline(p);
  const {gaps,shots} = await runAnalysis({...cfg,ends},'./adaptive_camera.py');
  if (shots.length!==ends.length) throw Error('Shot count mismatch');
  const decisions = shots.map(([standard,directionLock],index)=>({index,standard,directionLock,
    ...chooseCamera(standard,directionLock)}));
  const result = {gaps,decisions,studioVerified:false};
  if (!cfg.output || decisions.some(d=>!d.mode)) return result;
  const dir = resolve(cfg.output);
  if (!/^[\w-]+$/.test(basename(dir))) throw Error('Use a simple new draft directory');
  for (const d of decisions) setSphereStabilization(video.clips[d.index],d.mode);
  return {...result,draft:await publish(p,video,dir,cfg.project)};
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const nativeFeedbackSchema = z.object({
  project: local.refine(s => /\.insproj$/i.test(s)), file: local.refine(s => /\.mp4$/i.test(s)),
  output: local.optional(), pair: z.object({ project: hash, file: hash }).strict().optional(),
  selected: z.array(z.number().int().nonnegative()).min(1).max(30).optional(),
  calibration: z.array(z.object({ index: z.number().int().nonnegative(),
    tiltDeg: z.number().min(-6).max(16), fovDeg: z.number().min(-16).max(0)
  }).strict()).min(1).max(30).optional(),
}).strict();

export function feedbackTimeline(p, {allowFlat=false} = {}) {
  if (!Array.isArray(p?.tracks) || p.tracks.some(t => !Array.isArray(t?.clips))) {
    throw Error('Expected project tracks with clip arrays');
  }
  const videos = p.tracks.filter(t => t.type === 0 && t.clips.length);
  const [video] = videos;
  if (p.fps !== 30 || p.aspectRatio !== '16:9' || p.isPanoramic || p.multiViewUsed ||
      p.markTrimIn !== 0 || p.markTrimEnd !== p.frames || p.frames > 5400 ||
      videos.length !== 1 || video.visible !== true || video.locked ||
      (video.transitions !== undefined && (!Array.isArray(video.transitions) || video.transitions.length)) ||
      video.clips.length > 30 || p.tracks.some(t => t !== video && t.type !== 2 && t.clips.length)) {
    throw Error('Expected full-range 16:9 30 fps project with one unobstructed video track');
  }
  let cursor = 0;
  const ends = video.clips.map((c, i) => {
    const len = clipLength(c);
    const flat = allowFlat && /\.mp4$/i.test(c.url);
    if (!local.safeParse(c.url).success || (!flat && !/\.insv$/i.test(c.url)) || c.state !== 0 ||
        c.fps !== 30 || c.startFrame !== cursor || c.default_factor !== 1 ||
        c.has_set_play_rate_manually || Object.keys(c.play_rate_track ?? {}).length ||
        c.deep_track?.deep_track_list?.length || (!flat && c.enable_user_keyframe !== true) ||
        ![c.sourceFrames, c.leftTrim, c.rightTrim].every(n => Number.isSafeInteger(n) && n >= 0) ||
        c.sourceFrames !== c.source_total_frames || c.source_left_trim !== c.leftTrim ||
        c.source_right_trim !== c.rightTrim || len < 30) throw Error(`Invalid trim, timing or view at shot ${i}`);
    if (flat) return cursor += len;
    // The general keyframe reader sorts and filters nodes. Validate the stored
    // sequence instead: a draft must not silently carry broken curve links.
    const nodes = c.key_frame_track?.node_list;
    const names = new Set();
    if (!Array.isArray(nodes) || (nodes.length && nodes.length % 2 === 0) || nodes.some((n, j) => {
      if (n?.node_type !== j % 2) return true;
      if (j % 2) return n.name !== `${nodes[j - 1].name}-${nodes[j + 1]?.name}`;
      if (typeof n.name !== 'string' || !n.name.trim() || names.has(n.name)) return true;
      names.add(n.name);
      return false;
    })) throw Error(`Invalid native key chain at shot ${i}`);
    const keys = nodes.filter(n => n.node_type === 0);
    if (keys.some((k, j) => !Number.isInteger(k.time) || k.time < 0 || k.time >= len ||
        k.src_time !== c.leftTrim + k.time || (j && k.time <= keys[j - 1].time))) {
      throw Error(`Invalid key timing at shot ${i}`);
    }
    cursor += len;
    return cursor;
  });
  if (cursor !== p.frames) throw Error('Project length differs from shot chain');
  return { video, ends };
}

async function digest(file) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

export async function publish(p, video, dir, source) {
  const now = new Date();
  const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString()
    .slice(0, 19).replaceAll('-', '.').replace('T', ' ');
  Object.assign(p, { id: randomUUID().toUpperCase(), name: basename(dir), projectPath: projectPath(dir),
    creationTime: stamp, lastModifiedTime: stamp });
  for (const c of video.clips) repointDeepTrack(c, p);
  const album = albumInfoFor({ tracks: [video] }); // Imported music is not footage.
  // Studio may retain the full camera name instead of the generated short name.
  const previous = await readFile(join(dirname(source), 'project_album_info.data'), 'utf8')
    .then(JSON.parse).catch(err => { if (err.code !== 'ENOENT') throw err; });
  for (const node of album.album_tree.nodes) {
    const url = node.media_card_uuid;
    const snapshot = previous?.media_card_snapshots?.[url];
    if (snapshot?.uuid === url && snapshot.source === 'local' && typeof snapshot.display_name === 'string' && snapshot.display_name) {
      node.name = snapshot.display_name;
      album.media_card_snapshots[url] = { ...album.media_card_snapshots[url], ...snapshot };
    }
  }
  const file = join(dir, `${p.id}.insproj`);
  await mkdir(dir); // Exclusive, non-recursive. Publish the project last.
  for (const [path, text] of [[join(dir, '.mcp-built'), 'native-feedback'],
    [join(dir, 'project_album_info.data'), JSON.stringify(album)], [file, JSON.stringify(p)]]) {
    await writeFile(path, text, { flag: 'wx' });
    if (await readFile(path, 'utf8') !== text) throw Error(`Readback failed: ${path}`);
  }
  return file;
}

export function calibratedView(source, { tiltDeg, fovDeg }) {
  const clip = structuredClone(source);
  const delta = { pan: 0, tilt: tiltDeg * Math.PI / 180, fov: fovDeg * Math.PI / 180 };
  if (!tiltDeg && !fovDeg) throw Error('Empty calibration');
  for (const k of clip.key_frame_track.node_list) {
    if (k.node_type !== 0) continue;
    k.tilt += delta.tilt;
    k.fov += delta.fov;
    if (![k.tilt,k.fov].every(Number.isFinite) || Math.abs(k.tilt) > 75*Math.PI/180 ||
        k.fov < 50*Math.PI/180 || k.fov > 120*Math.PI/180) throw Error('Calibration outside view limits');
  }
  return { clip, delta };
}

export async function nativeFeedback(input) {
  const cfg = nativeFeedbackSchema.parse(input);
  const raw = await readFile(cfg.project);
  const p = JSON.parse(raw.toString('utf8'));
  const { video, ends } = feedbackTimeline(p);
  const selected = new Set(cfg.selected);
  const profiles = new Map(cfg.calibration?.map(c => [c.index, c]));
  if (cfg.calibration && (profiles.size !== cfg.calibration.length || profiles.size !== selected.size ||
      cfg.calibration.some(c => !selected.has(c.index)))) throw Error('Expected one calibration per selected shot');
  let dir;
  if (cfg.output || cfg.selected || cfg.pair) {
    if (!cfg.output || !cfg.pair || !selected.size || selected.size !== cfg.selected.length ||
        cfg.selected.some(i => i >= ends.length)) throw Error('Provide output, confirmed pair and unique valid shot indices together');
    dir = resolve(cfg.output);
    const source = dirname(await realpath(cfg.project));
    const parent = await realpath(dirname(dir));
    if (!/^[\w-]+$/.test(basename(dir)) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(basename(dir)) || relative(dirname(source), parent) ||
        !relative(source, dir) || /(^|[\\/])(Insta360|TimelineProject|Insta360 Studio)([\\/]|$)/i.test(parent)) {
      throw Error('Expected a new sibling directory outside Studio');
    }
    // Reject even dangling links before probing media. Exclusive mkdir and wx
    // remain authoritative if another caller claims the name during analysis.
    const existing = await lstat(dir).catch(err => { if (err.code !== 'ENOENT') throw err; });
    if (existing) throw Error('Output already exists; choose a new sibling directory');
  }
  const pair = { project: createHash('sha256').update(raw).digest('hex'), file: await digest(cfg.file) };
  if (dir && (pair.project !== cfg.pair.project || pair.file !== cfg.pair.file)) throw Error('Input pair hash mismatch');
  const analysis = await runAnalysis({ file: cfg.file, ends, analysisOnly: true }, './render_feedback.py');
  if (analysis.shots.length !== ends.length) throw Error('Shot count mismatch');
  const shots = analysis.shots.map((m, i) => {
    const start = video.clips[i].startFrame;
    if (m.samples !== Math.ceil(ends[i] / 10) - Math.ceil(start / 10)) throw Error('Shot sample mismatch');
    const { clip, ...proposal } = proposeNativeCrop(video.clips[i], m.crop320);
    if (selected.has(i)) {
      if (m.eligible !== true || m.reasons?.length !== 0 || m.crop320[0] < 288 || proposal.status !== 'proposed') {
        throw Error(`Blocked shot ${i}: ${m.reasons?.join(', ') || proposal.status}`);
      }
      if (profiles.has(i)) {
        const override = calibratedView(video.clips[i], profiles.get(i));
        video.clips[i] = override.clip;
        Object.assign(proposal, { delta: override.delta, calibrated: true, assumption: 'operator-supplied relative angles' });
      } else video.clips[i] = clip;
    }
    return { index: i, start, end: ends[i], ...m, ...proposal, applied: selected.has(i) };
  });
  if (await digest(cfg.file) !== pair.file || await digest(cfg.project) !== pair.project) throw Error('Inputs changed during analysis');
  return { pair, ends, width: analysis.width, shots, contentVerified: false, studioVerified: false,
    draft: dir ? await publish(p, video, dir, cfg.project) : null };
}
