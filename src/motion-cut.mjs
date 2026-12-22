import { z } from 'zod';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { smartEdit } from './smart-edit.mjs';
import { clipLength, repointDeepTrack, projectPath } from './project.mjs';

const local=z.string().refine(s=>isAbsolute(s)&&!/^[/\\]{2}/.test(s));
export const motionSchema=z.object({project:local.refine(s=>/\.insproj$/i.test(s)),file:local.refine(s=>/\.mp4$/i.test(s)),output:local,native:z.boolean().default(false)});

// 12 + 24 + 12 source frames become 15 + 18 + 15 timeline frames.
export function nativeAccent(c,beat){
  const center=beat-c.startFrame+c.leftTrim;
  if(c.sourceFrames!==c.source_total_frames || c.source_left_trim!==c.leftTrim || c.source_right_trim!==c.rightTrim ||
     c.has_set_play_rate_manually || Object.keys(c.play_rate_track??{}).length || Object.keys(c.key_frame_track??{}).length ||
     !Number.isSafeInteger(center) || center-24<c.leftTrim+5 || center+24>c.sourceFrames-c.rightTrim-5) return false;
  const edges=[0,center-24,center-12,center+12,center+24,c.sourceFrames];
  c.play_rate_track={play_rate_model_list:[1,.8,4/3,.8,1].map((rate,i)=>({startTime:edges[i],endTime:edges[i+1],minPlayRate:rate,maxPlayRate:rate,name:randomUUID()}))};
  c.has_set_play_rate_manually=true;
  return true;
}
export async function motionCut(args){
  const {project,file,output,native}=motionSchema.parse(args);
  if(native?!/^[\w-]+$/.test(basename(output)):!/\.mp4$/i.test(output)) throw Error('Expected new directory for native, MP4 for render');
  const p=JSON.parse(await readFile(project,'utf8'));
  const video=p.tracks.filter(t=>t.type===0),music=p.tracks.filter(t=>t.type===2).flatMap(t=>t.clips);
  if(video.length!==1 || music.length!==1 || p.fps!==30 || p.markTrimIn!==0 || p.markTrimEnd!==p.frames || p.isPanoramic || p.tracks.some(t=>![0,2,6].includes(t.type)&&t.clips.length) || video[0].transitions?.some(t=>t.frames>6)) throw Error('Expected full Smart portrait draft without titles');
  let cursor=0;
  for(const c of video[0].clips){
    if(c.startFrame!==cursor || !local.safeParse(c.url).success || !/\.mp4$/i.test(c.url) || !(clipLength(c)>=12)) throw Error('Invalid shot');
    cursor+=clipLength(c);
  }
  if(cursor!==p.frames || !local.safeParse(music[0].url).success || clipLength(music[0])!==cursor) throw Error('Timeline mismatch');
  const {scenes,rhythm}=await smartEdit(p,[],[],[],{});
  if(!rhythm?.bpm) throw Error('Need aligned WAV with a stable pulse');
  const overlays=p.tracks.filter(t=>t.type===6).flatMap(t=>t.clips);
  const shots=scenes.map((s,i)=>{
    const end=scenes[i+1]?.cut??cursor;
    return {start:s.cut,end,skip:s.protectedShot||overlays.some(c=>c.startFrame<end && c.startFrame+90>s.cut)};
  });
  const input={file,output,native,music:music[0].url,shots,frames:cursor,bpm:rhythm.bpm,phase:rhythm.phase};
  const {stdout}=await promisify(execFile)('python',['-I','-B',fileURLToPath(new URL('./motion-cut.py',import.meta.url)),JSON.stringify(input)],{windowsHide:true,timeout:900000});
  const result=JSON.parse(stdout);
  if(!native) return result;
  const dir=resolve(output),name=basename(dir),now=new Date();
  const stamp=new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,19).replaceAll('-','.').replace('T',' ');
  Object.assign(p,{name,id:randomUUID(),projectPath:projectPath(dir),creationTime:stamp,lastModifiedTime:stamp});
  const applied=[];
  for(const c of video[0].clips){
    repointDeepTrack(c,{projectPath:dir,name});
    const cue=result.cues.find(q=>q.lo===c.startFrame+5);
    if(cue && nativeAccent(c,cue.beat)) applied.push(cue.beat);
  }
  if(!applied.length) throw Error('No eligible native timing window');
  const album='project_album_info.data',body=await readFile(join(dirname(project),album));
  const target=join(dir,p.id+'.insproj');
  await mkdir(dir);
  for(const [path,data] of [[join(dir,'.mcp-built'),'native motion'],[join(dir,album),body],[target,JSON.stringify(p)]]){
    await writeFile(path,data,{flag:'wx'});
    if(!(await readFile(path)).equals(Buffer.from(data))) throw Error('Draft verification failed');
  }
  return {file:target,applied,sections:result.sections,frames:cursor,nativeCamera:false,studioVerified:false};
}
