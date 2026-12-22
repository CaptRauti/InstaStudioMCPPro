import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { xmlToObject } from './insprj.mjs';
import { clipLength, measuredDoubleSpeed, projectPath, repointDeepTrack } from './project.mjs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';

export const speedSchema = z.object({
  file: z.string().refine(p => isAbsolute(p) && !p.includes('\0') && /\.inspro?j$/i.test(p),
    'Expected an absolute .insproj or .insprj file path'),
}).strict();

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function array(value, path) {
  if (!Array.isArray(value)) throw new Error(`Expected array at ${path}`);
  return value;
}

function inspectClip(clip, path, timeline) {
  if (!record(clip)) throw new Error(`Expected clip at ${path}`);
  const track = clip.play_rate_track;
  let state = 'unknown';
  if (!Object.hasOwn(clip, 'play_rate_track')) state = 'missing';
  else if (record(track) && !Object.keys(track).length) state = 'empty';
  else if (timeline && measuredDoubleSpeed(clip)) state = 'constant-2x';
  else if (!timeline && record(track) && Array.isArray(track.play_rate_model_list)) {
    const models = track.play_rate_model_list;
    if (!models.length) state = 'empty-list';
    else if (models.every(m => record(m) && [m.startTime, m.endTime, m.minPlayRate, m.maxPlayRate].every(Number.isFinite))) state = 'segments';
  }
  const item = { path, state };
  for (const key of ['id', 'fps', 'sourceFrames', 'has_set_play_rate_manually', 'play_rate_track']) {
    if (Object.hasOwn(clip, key)) item[key] = clip[key];
  }
  return item;
}

export function nativeSpeed(args) {
  const { file } = speedSchema.parse(args);
  const raw = readFileSync(file, 'utf8').trim();
  const timeline = /\.insproj$/i.test(file);
  const result = { ok: true, file, readOnly: true, encoding: 'json',
    note: 'Raw native fields only. Timebase unverified; no playback duration or default speed inferred.' };
  if (!timeline && raw.startsWith('<')) {
    const schemes = xmlToObject(raw).project?.schemes?.scheme;
    if (!schemes) throw new Error('Missing XML project schemes');
    const items = [schemes].flat().map((scheme, i) => {
      const rendering = scheme.preference?.rendering;
      const path = `project.schemes.scheme[${i}].preference.rendering`;
      return rendering && Object.hasOwn(rendering, 'play_rate')
        ? { path, state: 'legacy', play_rate: rendering.play_rate } : { path, state: 'missing' };
    });
    return { ...result, encoding: 'xml', items };
  }
  const doc = JSON.parse(raw);
  const items = timeline
    ? array(doc?.tracks, 'tracks').flatMap((track, i) =>
      array(track?.clips, `tracks[${i}].clips`).map((clip, j) =>
        inspectClip(clip, `tracks[${i}].clips[${j}]`, true)))
    : array(doc?.projects, 'projects').map((project, i) => inspectClip(project?.clip, `projects[${i}].clip`, false));
  return { ...result, items };
}

export const speedDraftSchema = z.object({
  source: z.string().refine(p => isAbsolute(p) && /\.insproj$/i.test(p)),
  output: z.string().refine(p => isAbsolute(p) && /^[a-z0-9_-]+$/i.test(basename(p))),
  clipIndex: z.number().int().nonnegative(),
}).strict();

export function createSpeedDraft(args) {
  const {source, output, clipIndex} = speedDraftSchema.parse(args);
  const dir = resolve(output), name = basename(dir);
  const p = JSON.parse(readFileSync(source, 'utf8'));
  const videos = array(p?.tracks,'tracks').filter(t => t?.type === 0);
  if (videos.length !== 1 || videos[0].locked || p.tracks.some(t =>
      !Array.isArray(t?.clips) || !Array.isArray(t.transitions) || (t.type !== 0 && (t.clips.length || t.transitions.length))) ||
      !Number.isSafeInteger(p.frames) || p.markTrimIn !== 0 || p.markTrimEnd !== p.frames || p.fps !== 30)
    throw Error('Expected full 30 fps video only; remove music first');
  const {clips, transitions} = videos[0], target = clips[clipIndex];
  if (!target || target.type !== 1 || !/\.mp4$/i.test(target.url) || !record(target.key_frame_track) ||
      Object.keys(target.key_frame_track).length || !record(target.media_process) || !record(target.audio_setting) ||
      target.audio_setting.currentFadeIn !== 0 || target.audio_setting.currentFadeOut !== 0 ||
      [target.sourceFrames,target.leftTrim,target.rightTrim].some(n => n % 2 !== 0)) throw Error('Expected flat MP4 without keyframes or fades and with even timing');
  const albumName = 'project_album_info.data';
  const text = readFileSync(join(dirname(source),albumName),'utf8'), album = JSON.parse(text);
  let cursor = 0;
  const positions = new Map();
  for (const [i,c] of clips.entries()) {
    if (typeof c?.id !== 'string' || !c.id.trim() || positions.has(c.id)) throw Error('Missing or duplicate clip id');
    positions.set(c.id,i);
    if (c.fps !== p.fps || c.startFrame !== cursor || c.has_set_play_rate_manually !== false ||
        !record(c.play_rate_track) || Object.keys(c.play_rate_track).length ||
        c.sourceFrames !== c.source_total_frames || c.leftTrim !== c.source_left_trim || c.rightTrim !== c.source_right_trim ||
        ![c.sourceFrames,c.leftTrim,c.rightTrim].every(n => Number.isSafeInteger(n) && n >= 0) || !clipLength(c) ||
        album.media_card_snapshots?.[c.url]?.uuid !== c.url || !album.tab_media_uuids.includes(c.url) ||
        !album.album_tree.nodes.some(n => n.media_card_uuid === c.url && album.album_tree.root_uuids.includes(n.node_uuid)) ||
        !isAbsolute(c.url) || !statSync(c.url).isFile()) throw Error('Invalid timeline, source or album entry');
    cursor += clipLength(c);
    repointDeepTrack(c,{projectPath:dir,name});
  }
  if (cursor !== p.frames) throw Error('Duration mismatch');
  target.play_rate_track = {play_rate_model_list:[{startTime:0,endTime:target.sourceFrames,minPlayRate:2,maxPlayRate:2,name:randomUUID()}]};
  target.has_set_play_rate_manually = true;
  target.sourceFrames /= 2; target.leftTrim /= 2; target.rightTrim /= 2;
  target.media_process.enableMotionBlur = true;
  target.audio_setting.maxFadeIn = target.audio_setting.maxFadeOut = Math.floor(clipLength(target)/2);
  // Studio does not store transitions in cut order. Resolve each gap by clip id.
  const gaps = new Set(), overlap = clips.map(()=>0);
  for (const tr of transitions) {
    const i = positions.get(tr?.prevClip);
    if (i === undefined || positions.get(tr.nextClip) !== i+1 || gaps.has(i) ||
        !Number.isSafeInteger(tr.frames) || tr.frames <= 0) throw Error('Invalid transition on video track');
    gaps.add(i);
    overlap[i] += tr.frames;
    overlap[i+1] += tr.frames;
  }
  if (clips.some((c,i)=>overlap[i] >= clipLength(c))) throw Error('Transitions exceed available clip length');
  cursor = 0;
  for (const c of clips) { c.startFrame = cursor; cursor += clipLength(c); }
  Object.assign(p,{name,id:randomUUID(),projectPath:projectPath(dir),frames:cursor,markTrimEnd:cursor});
  const file = join(dir,p.id+'.insproj');
  mkdirSync(dir);
  for (const [path,body] of [[join(dir,'.mcp-built'),'offline speed draft'],[join(dir,albumName),text],[file,JSON.stringify(p,null,4)]]) {
    writeFileSync(path,body,{flag:'wx'});
    if (readFileSync(path,'utf8') !== body) throw Error('Draft readback failed');
  }
  return {file,frames:cursor,seconds:cursor/p.fps,studioVerified:false};
}
