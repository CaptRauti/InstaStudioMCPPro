import { z } from 'zod';
import { readFile, mkdir, writeFile, stat } from 'node:fs/promises';
import { basename, isAbsolute, resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newProjectFrom, relayout, albumInfoFor, clipLength, probeSource } from './project.mjs';
import { addKeyframe } from './keyframes.mjs';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const local=z.string().refine(s=>isAbsolute(s)&&!/^[/\\]{2}/.test(s));
const project=local.refine(s=>/\.insproj$/i.test(s));
const view=z.tuple([z.number().min(-180).max(180),z.number().min(-75).max(75),z.number().min(50).max(120)]);
const stabilization=z.enum(['standard','directionLock','off']).optional();
export const sphereSchema=z.object({template:project,musicProject:project.optional(),output:local,stabilization,
  autoFollow:z.object({network:local.refine(s=>/\.prototxt$/i.test(s)),weights:local.refine(s=>/\.caffemodel$/i.test(s))}).strict().optional(),
  shots:z.array(z.object({file:local.refine(s=>/\.insv$/i.test(s)),start:z.number().int().nonnegative(),frames:z.number().int().min(30).max(900),from:view,to:view,stabilization})).min(1).max(30)});

export const directionSchema=z.object({template:project,musicProject:project,output:local,folder:local,stabilization,
  exclude:z.array(z.string().regex(/^VID_[\d_]+\.insv$/i)).optional(),
  date:z.string().regex(/^\d{8}$/).optional(),count:z.number().int().min(2).max(30),
  network:local.refine(s=>/\.prototxt$/i.test(s)),weights:local.refine(s=>/\.caffemodel$/i.test(s))});

const mp4=local.refine(s=>/\.mp4$/i.test(s));
export const feedbackSchema=z.object({file:mp4,output:mp4,nvenc:z.boolean().optional(),
  confirmedCarShots:z.array(z.number().int().nonnegative()).min(1).max(30).optional(),
  ends:z.array(z.number().int().positive().max(5400)).min(2).max(30)});

export async function renderFeedback(input){
  const cfg=feedbackSchema.parse(input);
  if(cfg.ends.some((n,i)=>n-(cfg.ends[i-1]??0)<30)) throw Error('Each shot needs at least 30 frames');
  return runAnalysis(cfg,'./render_feedback.py');
}

export async function directSphere(input){
  const cfg=directionSchema.parse(input);
  const plan=await runAnalysis(cfg,'./sphere_director.py');
  const draft=await sphereCut({...cfg,shots:plan.shots});
  return {...draft,plan};
}

export async function runAnalysis(cfg,name){
  const script=fileURLToPath(new URL(name,import.meta.url));
  const raw=await new Promise((resolve,reject)=>{
    const child=execFile('python',['-X','utf8',script],{timeout:240000,windowsHide:true},
      (err,out)=>err?reject(err):resolve(out));
    child.stdin.on('error',reject);
    child.stdin.end(JSON.stringify(cfg));
  });
  return JSON.parse(raw);
}

export function cameraPath({from,to,frames}){
  const delta=to.map((v,i)=>v-from[i]);
  delta[0]=((delta[0]+540)%360)-180;
  return Array.from({length:7},(_,i)=>{
    const u=i/6, ease=u*u*(3-2*u);
    const [pan,tilt,fov]=from.map((v,k)=>(v+ease*delta[k])*Math.PI/180);
    return {time:Math.round((frames-1)*u),pan,tilt,fov,roll:0,distance:.6};
  });
}

// X6 reframed INSV only. Harvested clips may carry flat-video defaults.
export function setSphereStabilization(c,mode='standard'){
  if(!c.stab_setting || !/\.insv$/i.test(c.url)) throw Error('Expected X6 INSV stabilization block');
  Object.assign(c.stab_setting,{supportStab:true,supportDirectionalLock:true,supportPanoFpv:true,
    enableStab:mode!=='off',enableDirectionalLock:mode==='directionLock',
    enableFpv:false,enablePanoFpv:false,enableImmerrsionStab:false,stabLevel:0});
}

export async function prepareSphere(args){
  const {template,musicProject,output,shots,stabilization,autoFollow}=sphereSchema.parse(args);
  const dir=resolve(output),name=basename(dir),base=JSON.parse(await readFile(template,'utf8'));
  const video=p=>p.tracks.find(t=>t.type===0);
  const model=video(base)?.clips.find(c=>/\.insv$/i.test(c.url)&&!c.has_set_play_rate_manually&&!c.deep_track?.deep_track_list?.length);
  if(!model || base.fps!==30 || base.aspectRatio!=='16:9' || base.isPanoramic || !/^[\w-]+$/.test(name)) throw Error('Need 16:9 30 fps reframed INSV template and simple output name');
  video(base).clips=[model];
  for(const file of new Set(shots.map(s=>s.file))){
    if(!(await stat(file)).isFile()) throw Error('Missing INSV');
    const m=probeSource(file);
    if(!m || m.width!==3840 || m.height!==3840 || Math.abs(m.fps-30)>.05) throw Error('Expected X6 3840-square lens at 30 fps');
  }
  const tracks=autoFollow?await runAnalysis({...autoFollow,shots},'./x6_follow.py'):[];
  const p=newProjectFrom(base,{name,projectPath:dir,sources:shots.map(s=>s.file),fps:30,aspectRatio:'16:9'});
  for(const [i,c] of video(p).clips.entries()){
    const s=shots[i],right=c.sourceFrames-s.start-s.frames;
    if(right<0) throw Error(`Short source at shot ${i}`);
    setSphereStabilization(c,s.stabilization ?? stabilization ?? (tracks[i]?'directionLock':'standard'));
    c.leftTrim=c.source_left_trim=s.start;c.rightTrim=c.source_right_trim=right;
    Object.assign(c.audio_setting,{currentVolume:musicProject?15:100,currentFadeIn:3,currentFadeOut:3,maxFadeIn:Math.floor(s.frames/2),maxFadeOut:Math.floor(s.frames/2)});
    let previous;
    for(const [j,k] of cameraPath(s).entries()) {
      if(tracks[i]){
        const [pan,tilt,fov]=view.parse(tracks[i].views[j]).map(v=>v*Math.PI/180);
        const yaw=previous===undefined?pan:pan+2*Math.PI*Math.round((previous-pan)/(2*Math.PI));
        Object.assign(k,{pan:yaw,tilt,fov});
        previous=yaw;
      }
      addKeyframe(c,{...k,srcTime:s.start+k.time});
    }
  }
  relayout(p);
  return {p,dir,shots,musicProject,tracks};
}

export async function attachMusic(p,musicProject){
  if(musicProject){
    const mp=JSON.parse(await readFile(musicProject,'utf8'));
    const audio=mp.tracks.filter(t=>t.type===2&&t.audible).flatMap(t=>t.clips),m=audio[0];
    if(mp.fps!==30 || audio.length!==1 || m.startFrame!==0 || clipLength(m)!==p.frames || !local.safeParse(m.url).success || !/\.wav$/i.test(m.url) || !(await stat(m.url)).isFile()) throw Error('Need matching imported WAV timeline');
    const track=p.tracks.find(t=>t.type===2&&t.audible&&!t.locked);
    if(!track) throw Error('No audio track');
    track.clips=[{...m,id:randomUUID()}];
  }
}

export async function sphereCut(args){
  const {p,dir,shots,musicProject,tracks}=await prepareSphere(args);
  const album=albumInfoFor(p);
  await attachMusic(p,musicProject);
  await mkdir(dir);
  const file=join(dir,p.id+'.insproj');
  for(const [path,data] of [[join(dir,'.mcp-built'),'sphere'],[join(dir,'project_album_info.data'),JSON.stringify(album)],[file,JSON.stringify(p)]]){
    await writeFile(path,data,{flag:'wx'});
    if(await readFile(path,'utf8')!==data) throw Error('Failed readback');
  }
  return {file,frames:p.frames,shots:shots.length,studioVerified:false,...(tracks.length?{tracking:tracks}:{})};
}
