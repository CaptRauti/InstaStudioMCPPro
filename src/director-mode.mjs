import { z } from 'zod';
import { isAbsolute, resolve } from 'node:path';
import { statSync, lstatSync, realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { probe, sample, shotQuality } from './highlights.mjs';
import { analyzeRhythm } from './rhythm.mjs';
import { timing } from './tour-preview.mjs';
import { renderBatch } from './montage.mjs';

const profiles = { travel: [6,.35], adventure: [3,.1], family: [7,.4], nature: [9,.6],
  motorcycle: [4,.12], social: [2,0], luxury: [8,.5], trailer: [3,0] };
const local = z.string().refine(p => isAbsolute(p) && !/^[/\\]{2}/.test(p));
const roles = ['opening','build','climax','ending'];
const variant = z.enum(['quality','chronological','story']);
const output = local.refine(p => /\.mp4$/i.test(p));
const range = z.object({ file: local, role:z.enum(roles).optional(), in: z.number().finite().nonnegative(), out: z.number().finite().positive(),
  review: z.enum(['unreviewed','person','private','clear']).default('unreviewed') }).strict();
const schema = z.object({ ranges: z.array(range).min(1).max(100), profile: z.enum(Object.keys(profiles)).default('travel'),
  seconds: z.number().int().min(4).max(300), output, title: z.string().trim().min(1).max(90).optional(),
  soundtrack: z.object({ file: local, rightsReference: z.string().trim().min(1), confirmed: z.literal(true) }).strict().optional(),
  alternates:z.array(z.object({variant,output}).strict()).max(2).default([]),
  variant: variant.default('quality'), render: z.boolean().default(false) }).strict();
export const modeSchema = schema.shape;
const key = file => resolve(file.replaceAll('\\','/')).toLowerCase();
function identity(file) {
  const s = statSync(file,{bigint:true,throwIfNoEntry:false});
  if (!s) return key(file);
  return s.ino ? `${s.dev}:${s.ino}` : key(realpathSync.native(file));
}
export function reviewRanges(ranges) {
  const allowed = [], excluded = [];
  const rows = ranges.map(x => range.parse(x));
  const ids = new Map(rows.map(r => [r.file,identity(r.file)]));
  for (const r of rows) {
    if (r.out <= r.in || r.out-r.in > 300) throw Error('Invalid source interval');
    const conflict = rows.some(x => x.review !== 'clear' && x.in < r.out && x.out > r.in &&
      (key(x.file) === key(r.file) || ids.get(x.file) === ids.get(r.file)));
    if (r.review !== 'clear' || conflict) excluded.push({...r, conflict});
    else allowed.push(r);
  }
  return { allowed, excluded };
}
export function assertReviewed(shots, chosen) {
  if (shots.length !== chosen.length) throw Error('Unexpected shot count');
  shots.forEach((s,i) => {
    const r = chosen[i];
    if (r.review !== 'clear' || s.file !== r.file || identity(s.file) !== r.id ||
        !(r.in <= s.in && s.in < s.out && s.out <= r.out) || s.volume !== 0)
      throw Error('Shot outside reviewed boundaries or camera audio enabled');
  });
}

const run = promisify(execFile);
export async function checkRender(file, seconds, music = false) {
  const p = await probe(file);
  const durationOk = Math.abs(p.duration-seconds) <= 2/30 && Math.abs(p.audioSeconds-seconds) <= .1;
  const {stderr} = await run('ffmpeg',['-hide_banner','-nostats','-nostdin','-xerror','-abort_on','empty_output_stream',
    '-protocol_whitelist','file','-i',p.path,'-map','0:v:0','-map','0:a:0',
    '-vf','blackdetect=d=0.5:pix_th=0.1,freezedetect=n=-60dB:d=1','-af','volumedetect','-f','null','-'],
    {windowsHide:true,timeout:1800000,maxBuffer:8*1024**2});
  const starts = pattern => Array.from(stderr.matchAll(pattern),m => Number(m[1]));
  const black = starts(/black_start:\s*([\d.]+)/g);
  const freeze = starts(/freeze_start:\s*([\d.]+)/g);
  const peakDb = Number(stderr.match(/max_volume:\s*(-?[\d.]+) dB/)?.[1]);
  const audioOk = Number.isFinite(peakDb) && (music || peakDb <= -90);
  return {ok:durationOk && audioOk && !black.length && !freeze.length,decoded:true,durationOk,
    seconds:p.duration,black,freeze,peakDb,audioOk,audioPolicy:music?'soundtrack-only':'silence'};
}

export async function directorMode(input) {
  const a = schema.parse(input);
  const requests = [{variant:a.variant,output:a.output},...a.alternates];
  if (new Set(requests.map(r => key(r.output))).size !== requests.length ||
      new Set(requests.map(r => r.variant)).size !== requests.length) throw Error('Use distinct outputs and variants');
  const {allowed,excluded} = reviewRanges(a.ranges);
  const [pace,transition] = profiles[a.profile];
  const ranked = [];
  for (const [i,r] of allowed.entries()) {
    const id = identity(r.file);
    const p = await probe(r.file);
    if (!p.video || !Number.isFinite(p.duration) || r.out > p.duration) throw Error('Interval exceeds video');
    if (r.out-r.in < Math.max(1,2*transition+.01)) continue;
    const quality = shotQuality(await sample(p.path,r.in,Math.min(r.out-r.in,pace)));
    const role = r.role ?? roles[Math.round(i*3/Math.max(1,allowed.length-1))];
    ranked.push({...r,id,quality,role,lutConverted:p.lutConverted});
  }
  const report = { excluded, manualReviewRequired:true, cameraAudio:false, automaticPersonDetection:false };
  const selections = requests.map(r => select(ranked,r.variant,a.seconds,pace,transition));
  const shortage = selections.find(s => s.missingSeconds);
  if (shortage) return {...report,ok:false,code:'NEED_REVIEWED_FOOTAGE',missingSeconds:shortage.missingSeconds};
  const music = a.soundtrack?.file;
  if (music) {
    const track = await probe(music), id = identity(music);
    if (track.video || a.ranges.some(r => identity(r.file) === id)) throw Error('Use separate audio-only music');
    if (!(track.audioSeconds >= a.seconds)) throw Error('Music too short');
  }
  const rhythm = music ? await analyzeRhythm({music,seconds:a.seconds}) : null;
  const versions = requests.map(({variant,output},i) => {
    const {shots,chosen} = selections[i];
    const plan = timing({shots,seconds:a.seconds,transition},rhythm);
    const job = {output, shots:plan.shots.map(s => ({...s,volume:0})), transition, music,
      musicVolume:.75, autoGrade:!chosen.some(r => r.lutConverted), fade:1, aspect:a.profile === 'social' ? '9:16' : '16:9',
      captions:a.title ? [{text:a.title,in:.5,out:Math.min(4,a.seconds-.5),position:'title'}] : []};
    assertReviewed(job.shots,chosen);
    return {variant,job,cuts:plan.cuts,bpm:plan.bpm,selection:chosen.map(({role,quality}) => ({role,score:quality.score}))};
  });
  if (a.render && requests.some(r => lstatSync(r.output,{throwIfNoEntry:false}))) throw Error('Output already exists');
  const result = a.render ? await renderBatch({jobs:versions.map(v => v.job)}) : null;
  for (const item of result?.results ?? []) {
    if (!item.ok) continue;
    try { item.quality = await checkRender(item.output,a.seconds,!!music); }
    catch (e) { item.quality = {ok:false,decoded:false,error:e.message}; }
    if (!item.quality.ok) item.ok = result.ok = false;
  }
  return {...report,ok:result?.ok ?? true,...versions[0],alternates:versions.slice(1),result,rightsReference:a.soundtrack?.rightsReference};
}

function select(rows,style,seconds,pace,transition) {
  const pool = [...rows];
  const quality = (a,b) => b.quality.score-a.quality.score;
  if (style === 'quality') pool.sort(quality);
  if (style === 'story') pool.sort((a,b) => roles.indexOf(a.role)-roles.indexOf(b.role) || quality(a,b));
  const limit = Math.min(60,pool.length,Math.floor(seconds/Math.max(1,2*transition+.01)));
  let chosen = [], capacity = 0;
  const target = Math.max(style === 'story' ? 4 : 1,Math.ceil(seconds/pace));
  for (let count = Math.min(limit,target); count <= limit; count++) {
    chosen = pool.slice(0,count);
    if (style === 'story' && count > 1) {
      // Reserve the closing beat even on short cuts.
      const beats = roles.map(role => pool.find(r => r.role === role)).filter(Boolean);
      const keep = new Set(beats.length <= count ? beats : [...beats.slice(0,count-1),beats.at(-1)]);
      for (const r of pool) if (keep.size < count) keep.add(r);
      chosen = pool.filter(r => keep.has(r));
    }
    capacity = chosen.reduce((sum,r) => sum+(r.out-r.in),0)-transition*Math.max(0,count-1);
    if (capacity >= seconds-1e-8) break;
  }
  if (capacity < seconds-1e-8) return {missingSeconds:seconds-capacity};
  // Redistribute unused time from shorter ranges without extending any approval.
  let budget = seconds+transition*(chosen.length-1);
  const lengths = new Map();
  for (const r of [...chosen].sort((a,b) => (a.out-a.in)-(b.out-b.in))) {
    const take = Math.min(r.out-r.in,budget/(chosen.length-lengths.size));
    lengths.set(r,take);
    budget -= take;
  }
  return {chosen,shots:chosen.map(r => ({file:r.file,in:r.in,out:Math.min(r.out,r.in+lengths.get(r))}))};
}
