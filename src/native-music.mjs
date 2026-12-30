import {beatEdit,musicGrid} from './beat-edit.mjs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mkdir, open, readFile, realpath, stat, writeFile, unlink, rmdir } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import { createReadStream } from 'node:fs';
import { studioRoots } from './assets.mjs';
import { clipLength, measuredDoubleSpeed, projectPath, readProject, repointDeepTrack } from './project.mjs';
import { z } from 'zod';


export const musicSchema = z.object({
  action: z.literal('inspect').default('inspect'),
  file: z.string().refine(p => isAbsolute(p) && !p.includes('\0') && /\.insproj$/i.test(p),
    'Expected absolute .insproj path'),
}).strict();

// MCPReelV3_Kopieren references the imported WAV, not the MP3 display name.
const importedId = /^imported_\d+_[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function imported(c) {
  return c.type === 2 && c.online === false && typeof c.url === 'string' && isAbsolute(c.url) &&
    importedId.test(c.resourceId) &&
    c.url.endsWith(`/imported_audio/${c.resourceId}.wav`);
}
const record = z.object({}).passthrough();
const timeline = z.object({ tracks: z.array(record.extend({
  type: z.number().int(), clips: z.array(record),
})) });

export function inspectMusic(project) {
  const { tracks } = timeline.parse(project);
  const audioTracks = [];
  const candidates = [];
  let videoAudioSettings = 0;
  function visit(value, path) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const at = Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`;
      if (/music|bgm/i.test(key) || (typeof child === 'string' && /\.(mp3|wav|aac|m4a|flac|ogg|opus|aiff?)$/i.test(child))) {
        candidates.push({ path: at, ...(Array.isArray(child) ? { count: child.length } : {}) });
      }
      visit(child, at);
    }
  }
  visit(project, '$');
  const inventory = tracks.map((track, index) => {
    const { type, clips } = track;
    if (type === 0) videoAudioSettings += clips.filter(c => Object.hasOwn(c, 'audio_setting')).length;
    if (type === 2) audioTracks.push({ index, track });
    return { index, type, clipCount: clips.length, keys: Object.keys(track) };
  });
  return { inventory, audioTracks, videoAudioSettings, candidates,
    musicStatus: audioTracks.some(a => a.track.clips.some(imported)) ? 'imported-audio' :
      candidates.length || audioTracks.some(a => a.track.clips.length)
      ? 'unverified-candidates' : 'no-evidence',
    writable: false,
    limitation: 'Read-only. Offline transfer supports one full-length imported WAV template only; playback is not verified.' };
}

export async function nativeMusic(args) {
  const { file } = musicSchema.parse(args);
  return { file, ...inspectMusic(await readProject(file)) };
}

const raw = z.number().int().nonnegative().safe();
const controls = z.object({ volume: raw.max(100).optional(), fadeIn: raw.optional(), fadeOut: raw.optional() }).strict();
const nonempty = v => Object.values(v).some(n => n !== undefined);
const mixSchema = z.object({
  music: controls.refine(nonempty, 'Empty music controls').optional(),
  video: z.array(z.object({ id: z.string().uuid(), settings: controls.refine(nonempty, 'Empty video controls') }).strict()).min(1).optional(),
}).strict().refine(nonempty, 'Empty mix');

// Only existing native fields; keep the other edge when changing one fade.
export function applyControls(c, settings, length, kind) {
  const a = c.audio_setting;
  if (a?.audioDetached !== false || (kind === 'video' && (c.type !== 1 || a.supportAudio !== true || measuredDoubleSpeed(c))))
    throw Error('Unsupported or detached audio');
  const before = { volume: a.currentVolume, fadeIn: a.currentFadeIn, fadeOut: a.currentFadeOut };
  const after = { ...before, ...settings };
  for (const v of [before, after]) {
    if (![v.volume, v.fadeIn, v.fadeOut, a.maxFadeIn, a.maxFadeOut].every(n => Number.isSafeInteger(n) && n >= 0) ||
        v.volume > 100 || v.fadeIn > a.maxFadeIn || v.fadeOut > a.maxFadeOut || v.fadeIn + v.fadeOut > length)
      throw Error('Missing or out-of-range audio fields, fade limits or overlapping fades');
  }
  Object.assign(a, { currentVolume: after.volume, currentFadeIn: after.fadeIn, currentFadeOut: after.fadeOut });
  return { kind, id: c.id, before, after };
}

const localAudio=z.string().regex(/^[A-Za-z]:[\\/][^:\r\n]+\.(mp3|wav)$/i);
export const soundtrackSchema=controls.extend({beatSync:z.enum(['cuts','speed']).optional(),file:localAudio.optional(),cameraVolume:raw.max(100).optional(),
  cue:z.object({file:localAudio,startFrame:raw,frames:raw.min(3),volume:raw.max(100)}).strict().optional()}).refine(nonempty,'Empty soundtrack settings');
function audioClip(base,file,startFrame,frames,dir,assets) {
  if(frames>18000) throw Error('Audio clip exceeds ten minutes');
  const size=frames*6400;
  const pcm=execFileSync('ffmpeg',['-nostdin','-v','error','-xerror','-protocol_whitelist','file','-f',file.toLowerCase().endsWith('.wav')?'wav':'mp3','-i',file,'-map','0:a:0','-t',String(frames/30),'-ar','48000','-ac','2','-f','s16le','pipe:1'],{windowsHide:true,maxBuffer:size+65536,timeout:120000});
  if(pcm.length!==size) throw Error('Audio must cover the requested duration');
  const data=Buffer.alloc(44+size);
  data.write('RIFF');data.writeUInt32LE(size+36,4);data.write('WAVEfmt ',8);
  data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(2,22);
  data.writeUInt32LE(48000,24);data.writeUInt32LE(192000,28);data.writeUInt16LE(4,32);
  data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(size,40);pcm.copy(data,44);
  const resourceId=`imported_${Date.now()}_${randomUUID()}`,to=join(dir,resourceId+'.wav');
  assets.push({to,data});
  const c=structuredClone(base);
  c.online=false;
  c.importTime=Date.now();
  Object.assign(c,{id:randomUUID(),name:basename(file),url:to.replaceAll('\\','/'),resourceId,startFrame,sourceFrames:frames,source_total_frames:frames,leftTrim:0,rightTrim:0,source_left_trim:0,source_right_trim:0});
  Object.assign(c.audio_setting,{currentFadeIn:0,currentFadeOut:0,maxFadeIn:Math.min(300,Math.floor(frames/2)),maxFadeOut:Math.min(300,Math.floor(frames/2))});
  return c;
}
export function mixSoundtrack(copy,input,assets=[]) {
  const {file,cameraVolume,cue,beatSync,...settings}=soundtrackSchema.parse(input);
  const tracks=copy.tracks.filter(t=>t.type===2&&t.clips.length);
  if(tracks.length!==1||tracks[0].locked||!tracks[0].audible||copy.fps!==30) throw Error('Expected one audible unlocked music track at 30 fps');
  const base=tracks[0].clips[0];
  if((file||cue)&&(base.type!==2||base.fps!==30||base.has_set_play_rate_manually!==false||JSON.stringify(base.play_rate_track)!=='{}')) throw Error('Unsupported music source');
  if(cue&&cue.startFrame+cue.frames>copy.frames) throw Error('Cue exceeds timeline');
  const clips=file?[audioClip(base,file,0,copy.frames,copy.projectPath,assets)]:structuredClone(tracks[0].clips);
  let end=0;
  for(const [i,c] of clips.entries()) {
    const length=c.sourceFrames-c.leftTrim-c.rightTrim;
    if(c.type!==2||c.fps!==30||c.startFrame!==end||![c.sourceFrames,c.leftTrim,c.rightTrim].every(v=>Number.isSafeInteger(v)&&v>=0)||length<=0) throw Error('Unexpected music timing');
    const opts={...settings};
    if(i) delete opts.fadeIn;
    if(i!==clips.length-1) delete opts.fadeOut;
    applyControls(c,opts,length,'music');
    end+=length;
  }
  if(end!==copy.frames) throw Error('Music must cover full timeline');
  const video=copy.tracks.filter(t=>t.type===0&&t.clips.length);
  if(beatSync){
    if(!file||video.length!==1) throw Error('Beat sync needs replacement music and one video track');
    beatEdit(video[0],copy.frames,musicGrid(assets.at(-1).data),beatSync==='speed');
  }
  if(cameraVolume!==undefined) {
    if(video.length!==1||video[0].locked||video[0].clips.some(c=>!c.audio_setting?.supportAudio||c.audio_setting.audioDetached!==false)) throw Error('Unsupported camera audio');
  }
  if(cue) {
    const sound=audioClip(base,cue.file,cue.startFrame,cue.frames,copy.projectPath,assets);
    applyControls(sound,{volume:cue.volume},cue.frames,'music');
    copy.tracks.splice(copy.tracks.indexOf(tracks[0])+1,0,{...tracks[0],id:randomUUID(),z:Math.min(...copy.tracks.map(t=>t.z))-1,clips:[sound],transitions:[]});
  }
  if(cameraVolume!==undefined) {
    video[0].audible=cameraVolume>0;
    for(const c of video[0].clips) c.audio_setting.currentVolume=cameraVolume;
  }
  tracks[0].clips=clips;
}

export const musicDraftSchema = z.object({
  mix: mixSchema.optional(),
  selection: z.object({ resourceId: z.string().regex(importedId), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
  source: musicSchema.shape.file, donor: musicSchema.shape.file,
  output: z.string().refine(p => isAbsolute(p) && !p.includes('\0') &&
    /^[a-z0-9_-][a-z0-9 _-]{0,79}$/i.test(basename(p)) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(basename(p)), 'Expected absolute new folder'),
}).strict();

function audioTrack(data, count) {
  timeline.parse(data);
  const tracks = data.tracks.filter(t => t.type === 2);
  const [track] = tracks;
  if (tracks.length !== 1 || track.locked !== false || track.audible !== true ||
      !Array.isArray(track.transitions) || track.transitions.length || track.clips.length !== count)
    throw Error(`Expected one unlocked audible type-2 track with ${count} clips and no transitions`);
  return track;
}

async function media(url) {
  const info = await stat(url);
  if (!info.isFile() || !info.size) throw Error(`Missing or empty media: ${url}`);
}

// Only the observed canonical PCM16 layout. Never estimate from RIFF size alone.
async function verifyWav(url, frames, fps) {
  const wav = await open(url, 'r');
  try {
    const b = Buffer.alloc(44);
    const { bytesRead } = await wav.read(b, 0, b.length, 0);
    const channels = b.readUInt16LE(22), rate = b.readUInt32LE(24);
    const stride = b.readUInt16LE(32), bytes = b.readUInt32LE(40);
    if (bytesRead !== 44 || b.toString('latin1', 0, 4) !== 'RIFF' ||
        b.readUInt32LE(4) + 8 !== (await wav.stat()).size || b.readUInt32LE(4) !== bytes + 36 ||
        b.toString('latin1', 8, 16) !== 'WAVEfmt ' || b.readUInt32LE(16) !== 16 ||
        b.readUInt16LE(20) !== 1 || !channels || !rate || b.readUInt16LE(34) !== 16 ||
        stride !== channels * 2 || b.readUInt32LE(28) !== rate * stride ||
        b.toString('latin1', 36, 40) !== 'data' || !bytes || bytes % stride !== 0)
      throw Error('Invalid, truncated or unsupported PCM16 WAV');
    if (frames !== undefined && (!Number.isSafeInteger(fps) || BigInt(bytes / stride) * BigInt(fps) !== BigInt(frames) * BigInt(rate)))
      throw Error('Expected WAV sample count to match the full timeline at integer fps');
    return { channels, rate, samples: bytes / stride, seconds: bytes / stride / rate };
  } finally { await wav.close(); }
}

function supportedTiming(c) {
  // clipLength alone intentionally falls back to normal speed for unknown models.
  return measuredDoubleSpeed(c) || (c.has_set_play_rate_manually === false &&
    JSON.stringify(c.play_rate_track) === '{}' && c.sourceFrames === c.source_total_frames &&
    c.source_left_trim === c.leftTrim && c.source_right_trim === c.rightTrim);
}

function inside(root, target) {
  const rel = relative(root, target);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function regular(root, file) {
  const s = await lstat(file);
  if (!s.isFile() || !s.size || s.nlink !== 1 || relative(root, await realpath(file)) !== relative(root, file))
    throw Error('Expected a standalone local music file without redirects');
  return s.size;
}

export const librarySchema = z.object({ donor: musicSchema.shape.file.optional() }).strict();
export async function musicLibrary(args = {}) {
  const { donor } = librarySchema.parse(args);
  const root = await realpath(studioRoots().download);
  const entries = [], issues = [];
  const clip = donor ? audioTrack(await readProject(donor), 1).clips[0] : null;
  async function list(dir) {
    try {
      if (relative(root, await realpath(dir)) !== relative(root, dir)) throw Error('Redirected directory');
      return (await readdir(dir, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name));
    } catch (e) { issues.push({ path: relative(root, dir), reason: e.code || e.message }); return []; }
  }
  let names = [];
  try {
    const meta = join(root, 'info', 'persistent_music.json');
    await regular(root, meta);
    const rows = JSON.parse((await readFile(meta, 'utf8')).replace(/^\uFEFF/, ''));
    if (!Array.isArray(rows)) throw Error('Invalid music metadata');
    names = rows.filter(r => typeof r?.localUrl === 'string' && isAbsolute(r.localUrl));
  } catch (e) { issues.push({ path: 'info/persistent_music.json', reason: e.code || 'Metadata unavailable' }); }
  async function add(kind, resourceId, file) {
    try {
      const bytes = await regular(root, file);
      const item = { kind, resourceId, file: projectPath(file), bytes, selection: null };
      if (kind === 'imported') {
        item.pcm = await verifyWav(file);
        item.selection = { resourceId, sha256: await digest(file) };
        if (clip && imported(clip) && clip.resourceId === resourceId && clip.url === item.file) item.donorName = clip.name;
      } else if (kind === 'catalog') {
        const hits = names.filter(r => r.musicId === resourceId && resolve(r.localUrl) === file);
        if (hits.length === 1) item.name = hits[0].musicName;
      }
      entries.push(item);
    } catch (e) { issues.push({ path: relative(root, file), reason: e.code || e.message }); }
  }
  for (const kind of ['imported_audio','audio','template']) {
    const dir = join(root, kind);
    for (const entry of await list(dir)) {
      const id = entry.name, path = join(dir, id);
      if (kind === 'imported_audio') {
        if (!/\.wav$/i.test(id)) continue;
        if (!id.endsWith('.wav') || !importedId.test(id.slice(0,-4))) { issues.push({path:id,reason:'Unknown WAV ID'}); continue; }
        await add('imported', id.slice(0,-4), path);
      } else if (/^\d+$/.test(id) && entry.isDirectory()) {
        if (kind === 'audio') {
          for (const version of await list(path)) if (version.isDirectory() && /^\d+$/.test(version.name))
            await add('catalog', id, join(path, version.name, id + '.mp3'));
        } else {
          for (const f of await list(join(path, 'music'))) if (/\.mp3$/i.test(f.name))
            await add('template', `autocut_bgm:${id}`, join(path, 'music', f.name));
        }
      }
    }
  }
  return { entries, issues, limitation: 'MP3 presence only. Only imported PCM selections with a matching donor can be transferred.' };
}

async function verifySelection(selection, clip) {
  const root = await realpath(studioRoots().download);
  const file = join(root, 'imported_audio', selection.resourceId + '.wav');
  if (clip.resourceId !== selection.resourceId || clip.url !== projectPath(file)) throw Error('Music selection does not match donor');
  await regular(root, file);
  if (await digest(file) !== selection.sha256) throw Error('Music selection changed; refresh the library');
}

export async function createMusicDraft(args) {
  const { source, donor, output, selection, mix } = musicDraftSchema.parse(args);
  if (mix && !selection) throw Error('A mix requires a verified selection');
  const [src, ref, parent] = await Promise.all([realpath(source), realpath(donor), realpath(dirname(resolve(output)))]);
  const name = basename(output), dir = join(parent, name);
  const albumName = 'project_album_info.data';
  const [data, template, albumText] = await Promise.all([
    readProject(src), readProject(ref), readFile(join(dirname(src), albumName), 'utf8'),
  ]);
  const album = JSON.parse(albumText);
  const roots = [dirname(src), dirname(ref), data.projectPath, template.projectPath];
  if (roots.some(p => typeof p !== 'string' || !isAbsolute(p) || inside(p, dir)) ||
      dir.split(sep).some(part => /^(TimelineProject|nle)$/i.test(part)))
    throw Error('Use an isolated output outside Studio and the input projects');

  const target = audioTrack(data, 0), [clip] = audioTrack(template, 1).clips;
  const { frames, fps } = data;
  if (!Number.isSafeInteger(frames) || frames <= 0 || !Number.isFinite(fps) || fps <= 0 ||
      [data, template].some(p => p.fps !== fps || p.frames !== frames || p.markTrimIn !== 0 || p.markTrimEnd !== frames) ||
      clip.fps !== fps || clip.sourceFrames !== frames || clip.source_total_frames !== frames ||
      [clip.startFrame, clip.leftTrim, clip.rightTrim, clip.source_left_trim, clip.source_right_trim].some(n => n !== 0))
    throw Error('Expected identical fps and full timeline length without music trims');
  if (!imported(clip) || !z.string().uuid().safeParse(clip.id).success || !clip.name ||
      clip.audio_setting?.audioDetached !== false || !Number.isFinite(clip.audio_setting.currentVolume) ||
      clip.has_set_play_rate_manually !== false || JSON.stringify(clip.play_rate_track) !== '{}' ||
      clip.roughTrimmed !== false || clip.deep_track || albumText.includes(clip.resourceId))
    throw Error('Unsupported imported WAV template or album');
  if (selection) await verifySelection(selection, clip);
  await media(clip.url);
  await verifyWav(clip.url, frames, fps);
  const videos = data.tracks.filter(t => t.type === 0);
  if (videos.length !== 1 || !videos[0].clips.length || data.tracks.some(t => t.type !== 0 && t.clips.length))
    throw Error('Expected one populated video track only');
  let cursor = 0;
  const ids = new Set();
  for (const c of videos[0].clips) {
    const length = supportedTiming(c) ? clipLength(c) : 0;
    if (!z.string().uuid().safeParse(c.id).success || ids.has(c.id) || c.fps !== fps || c.startFrame !== cursor ||
        ![c.source_total_frames, c.leftTrim, c.rightTrim].every(n => Number.isSafeInteger(n) && n >= 0) ||
        !Number.isSafeInteger(length) || length <= 0 || !isAbsolute(c.url) ||
        album.media_card_snapshots?.[c.url]?.uuid !== c.url || !album.tab_media_uuids?.includes(c.url) ||
        !album.album_tree?.nodes?.some(n => n.media_card_uuid === c.url && album.album_tree.root_uuids.includes(n.node_uuid)))
      throw Error('Invalid video timeline or missing album entry');
    ids.add(c.id);
    cursor += length;
    await media(c.url);
    repointDeepTrack(c, { projectPath: dir, name });
  }
  if (cursor !== frames) throw Error('Video duration mismatch');
  // Studio duplicates preserve local video/transition IDs and the entire video album.
  // albumInfoFor would incorrectly register the imported WAV as footage.
  target.clips.push({ ...clip, id: randomUUID() });
  const edits = [];
  if (mix?.music) edits.push(applyControls(target.clips[0], mix.music, frames, 'music'));
  if (mix?.video) {
    const [video] = videos;
    if (video.locked !== false || video.audible !== true) throw Error('Locked or muted video track');
    const byId = new Map(video.clips.map(c => [c.id, c]));
    for (const { id, settings } of mix.video) {
      const c = byId.get(id);
      if (!c) throw Error('Unknown or duplicate video clip ID');
      byId.delete(id);
      edits.push(applyControls(c, settings, clipLength(c), 'video'));
    }
  }
  data.id = randomUUID();
  data.name = name;
  data.projectPath = projectPath(dir);
  const now = new Date();
  const fmt = (values, separator) => values.map(n => String(n).padStart(2, '0')).join(separator);
  data.creationTime = data.lastModifiedTime = fmt([now.getFullYear(), now.getMonth()+1, now.getDate()], '.') +
    ' ' + fmt([now.getHours(), now.getMinutes(), now.getSeconds()], ':');
  const file = join(dir, data.id + '.insproj');
  const created = [];
  await mkdir(dir); // exclusive; never clean up a pre-existing directory
  try {
    for (const [path, text] of [[join(dir, '.mcp-built'), 'offline music draft'],
      [join(dir, albumName), albumText], [file, JSON.stringify(data, null, 4)]]) {
      await writeFile(path, text, { flag: 'wx' });
      created.push(path);
      if (await readFile(path, 'utf8') !== text) throw Error('Draft readback mismatch');
    }
    const saved = await readProject(file);
    if (JSON.stringify(saved) !== JSON.stringify(data)) throw Error('Project readback mismatch');
    const written = audioTrack(saved, 1).clips[0];
    if (selection) await verifySelection(selection, written);
    return { file, id: saved.id, frames, fps, music: written.url, resourceId: written.resourceId,
      ...(mix ? { edits } : {}), selectionVerified: Boolean(selection), registered: false, studioVerified: false };
  } catch (error) {
    await Promise.allSettled(created.map(path => unlink(path)));
    await rmdir(dir).catch(() => {});
    throw error;
  }
}
