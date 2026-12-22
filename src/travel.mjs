import { z } from 'zod';
import { readFile, access } from 'node:fs/promises';
import { resolve, basename, dirname } from 'node:path';
import { feedbackTimeline, publish } from './native-feedback.mjs';
import { setTransition } from './transitions.mjs';
import { clipLength } from './project.mjs';
import { mixedCut } from './mixed-cut.mjs';
import { probe, sample, shotQuality } from './highlights.mjs';

const local = z.string().regex(/^[A-Za-z]:[\\/][^\0:]+$/);
const project = local.refine(s => /\.insproj$/i.test(s));
const output = local.refine(s => /^[\w-]+$/.test(basename(resolve(s))));
const index = z.number().int().min(0).max(29);
export const mixSchema = z.object({project, flatTemplate:project, output,
  replacements:z.array(z.object({index, url:local.refine(s => /\.mp4$/i.test(s)),
    start:z.number().int().nonnegative().safe()}).strict()).min(1).max(29)}).strict();
export async function mixDraft(args) {
  return {draft:await mixedCut(mixSchema.parse(args)), studioVerified:false};
}
export const travelSchema = z.object({project, output:output.optional(),
  moves:z.array(z.object({index, pan:z.number().min(-60).max(60),
    zoom:z.number().min(-25).max(25).default(0), planet:z.boolean().default(false)
  }).strict()).min(1).max(30),
  transitions:z.array(z.object({after:index, frames:z.number().int().min(1).max(60),
    resourceId:z.string().uuid()}).strict()).max(29).default([])}).strict();

export function travelMove(clip, {pan, zoom, planet}) {
  const keys = clip.key_frame_track?.node_list?.filter(n => n.node_type === 0) ?? [];
  const end = clipLength(clip)-1;
  if (!/\.insv$/i.test(clip.url) || keys.length < 3 || keys[0].time !== 0 || keys.at(-1).time !== end ||
      keys.some(k => k.auto_fov || k.is_headtrack || ![k.pan,k.tilt,k.fov,k.distance].every(Number.isFinite))) {
    throw Error('Expected native INSV keys spanning the whole shot');
  }
  const mid = {...keys[Math.floor(keys.length/2)]}, rad = Math.PI/180;
  const ease = t => t*t*(3-2*t);
  for (const k of keys) {
    const t = k.time/end, u = ease(t);
    k.pan = mid.pan + rad*pan*(u-.5);
    k.fov = mid.fov + rad*zoom*(u-.5);
    if (planet) {
      const s = ease(Math.min(1,t*1.25));
      k.tilt = mid.tilt + (-Math.PI/2-mid.tilt)*s;
      k.fov = mid.fov + (145*rad-mid.fov)*s;
      k.distance = .6+.4*s;
    }
    if (k.fov < 30*rad || k.fov > 150*rad) throw Error('Unsupported field of view');
  }
  return keys.length;
}

export async function travelDraft(args) {
  const cfg = travelSchema.parse(args);
  const p = JSON.parse(await readFile(cfg.project,'utf8'));
  return applyTravel(p,cfg);
}

export const autoTravelSchema = z.object({project,output:output.optional(),
  planet:z.boolean().default(true),selectRanges:z.boolean().default(false),
  resourceId:z.string().uuid().optional()}).strict();

export function directTravel(clips,frames,{planet,resourceId,gaps=[],tracked=[]}) {
  const moves=[], transitions=[];
  for (const [index,c] of clips.entries()) {
    if(tracked[index]) continue;
    const len=clipLength(c), keys=c.key_frame_track?.node_list?.filter(n=>n.node_type===0);
    if (!/\.insv$/i.test(c.url) || len<90 || !keys || keys.length<3 || keys[0].time!==0 ||
        keys.at(-1).time!==len-1 || keys.some(k=>k.auto_fov || k.is_headtrack)) continue;
    const sign=moves.length%2 ? -1 : 1;
    moves.push({index,pan:sign*Math.min(32,Math.round(len/5)),zoom:sign*10,planet:false});
  }
  const center=m=>clips[m.index].startFrame+clipLength(clips[m.index])/2;
  const accent=moves.filter(m=>clipLength(clips[m.index])>=150 && center(m)>=frames*.4)
    .sort((a,b)=>Math.abs(center(a)-frames*.7)-Math.abs(center(b)-frames*.7))[0];
  if (planet && frames>=900 && accent) Object.assign(accent,{planet:true,pan:38,zoom:0});
  if (resourceId) {
    const count=Math.floor(frames/600);
    for (let j=1;j<=count;j++) {
      const target=frames*j/(count+1);
      const cuts=clips.slice(1).map((b,after)=>({after,b,a:clips[after]}))
        .filter(({a,b,after})=>Math.min(a.rightTrim,b.leftTrim)>=7 &&
          Math.min(clipLength(a),clipLength(b))>=60 &&
          !moves.some(m=>m.planet && (m.index===after || m.index===after+1)) &&
          transitions.every(t=>Math.abs(t.after-after)>1 && Math.abs(clips[t.after+1].startFrame-b.startFrame)>=240))
        .sort((x,y)=>{
          // Give major time jumps priority over a mechanically centred blend.
          const cost=cut=>Math.abs(cut.b.startFrame-target)-
            (gaps[cut.after]>=3600?frames*Math.min(.6,gaps[cut.after]/36000):0);
          return cost(x)-cost(y);
        });
      if (cuts.length) transitions.push({after:cuts[0].after,frames:14,resourceId});
    }
  }
  return {moves,transitions};
}

async function selectRange(c,index) {
  const original=c.leftTrim, len=clipLength(c), available=c.sourceFrames-len;
  const {path,duration,video}=await probe(c.url);
  if (!video || !Number.isFinite(duration) || Math.abs(duration*30-c.sourceFrames)>Math.max(3,c.sourceFrames*.002)) {
    return {index,skipped:'Source duration mismatch'};
  }
  let source=path;
  if (/^VID_\d{8}_\d{6}_\d+\.mp4$/i.test(basename(path))) {
    const proxy=resolve(dirname(path),basename(path).replace(/^VID_/i,'LRV_').replace(/\.mp4$/i,'.lrv'));
    const info=await probe(proxy).catch(()=>null);
    if (info?.video && Math.abs(info.duration-duration)<=.1 &&
        info.video.width*video.height===info.video.height*video.width) source=proxy;
  }
  const samples=[];
  for (const start of new Set([original,...[.1,.5,.85].map(x=>Math.round(x*available))])) {
    if (start!==original && Math.min(start,available-start)<7) continue;
    const images=await sample(source,start/30,len/30);
    if (images.length<Math.floor(len/10)) continue;
    samples.push({start,score:shotQuality(images).score});
  }
  if (samples[0]?.start!==original) return {index,skipped:'Incomplete original samples'};
  const best=samples.reduce((a,b)=>b.score>a.score ? b : a);
  if (best.score>samples[0].score*1.05) {
    c.leftTrim=c.source_left_trim=best.start;
    c.rightTrim=c.source_right_trim=available-best.start;
  }
  return {index,original,selected:c.leftTrim,proxy:source!==path,samples};
}

export async function autoTravel(args) {
  const cfg=autoTravelSchema.parse(args);
  const p=JSON.parse(await readFile(cfg.project,'utf8'));
  const {video:{clips}}=feedbackTimeline(p,{allowFlat:true});
  const ranges=[];
  if (cfg.selectRanges) for (const [i,c] of clips.entries()) {
    if (!/\.mp4$/i.test(c.url)) continue;
    if (c.audio_setting?.currentVolume!==0 || c.key_frame_track?.node_list?.length ||
        clips.some(other=>other!==c && resolve(other.url).toLowerCase()===resolve(c.url).toLowerCase())) {
      ranges.push({index:i,skipped:'Audio, keyframes or repeated source'});
    } else ranges.push(await selectRange(c,i));
  }
  const plan=directTravel(clips,p.frames,cfg);
  if (!plan.moves.length && !plan.transitions.length && !ranges.some(r=>r.original!==r.selected)) throw Error('No eligible edits');
  const result=await applyTravel(p,{...cfg,...plan});
  return {...result,plan,ranges};
}

export async function applyTravel(p,cfg) {
  const {video} = feedbackTimeline(p, {allowFlat:true});
  if (new Set(cfg.moves.map(m=>m.index)).size !== cfg.moves.length ||
      new Set(cfg.transitions.map(t=>t.after)).size !== cfg.transitions.length) throw Error('Duplicate target');
  for (const c of video.clips) await access(c.url);
  const keys = cfg.moves.map(m => {
    if (!video.clips[m.index]) throw Error('Unknown shot');
    return travelMove(video.clips[m.index],m);
  });
  for (const {after,frames,resourceId} of cfg.transitions) {
    const a=video.clips[after], b=video.clips[after+1];
    if (!b || Math.min(a.rightTrim,b.leftTrim,clipLength(a)/2,clipLength(b)/2)<Math.ceil(frames/2)) throw Error('Insufficient transition handles');
    const r=setTransition(video,{prevClip:a.id,nextClip:b.id,resourceId,frames});
    if (!r.ok) throw Error(r.error);
  }
  return {keys,frames:p.frames,transitions:cfg.transitions.length,studioVerified:false,
    draft:cfg.output ? await publish(p,video,resolve(cfg.output),cfg.project) : null};
}
