import { z } from 'zod';
import { basename, join, resolve } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { probe, sample } from './highlights.mjs';
import { describe, storyShots } from './story-shots.mjs';
import { directionSchema, runAnalysis, prepareSphere, attachMusic } from './sphere-cut.mjs';
import { newProjectFrom, relayout } from './project.mjs';
import { resolveMovie } from './movie-resources.mjs';
import { applyTravel, directTravel } from './travel.mjs';

export const movieSchema=directionSchema.extend({
  date:z.string().regex(/^\d{8}$/),flatTemplate:directionSchema.shape.template.optional(),
  template:directionSchema.shape.template.optional(),musicProject:directionSchema.shape.musicProject.optional(),
  network:directionSchema.shape.network.optional(),weights:directionSchema.shape.weights.optional(),
  modelDir:directionSchema.shape.folder.optional(),templateRoot:directionSchema.shape.folder.optional(),
  flatFolders:z.array(directionSchema.shape.folder).min(1).max(5),
  sphereCount:z.number().int().min(1).max(29),planet:z.boolean().default(true),
  output:directionSchema.shape.output.optional(),resourceId:z.string().uuid().optional()
}).strict();

function clock(s) {
  const match=/^VID_\d{8}_(\d\d)(\d\d)(\d\d)_/i.exec(basename(s.file));
  if (!match) throw Error('Expected timestamped VID source');
  return (+match[1]*3600 + +match[2]*60 + +match[3])*30+s.start;
}

export function arrange(shots,edges) {
  if (edges.length!==shots.length+1 || edges[0]!==0) throw Error('Cut count mismatch');
  return [...shots].sort((a,b)=>clock(a)-clock(b)).map((s,i)=>{
    const frames=edges[i+1]-edges[i];
    if (!Number.isSafeInteger(frames) || frames<30) throw Error('Invalid music cut');
    return {...s,frames};
  });
}

async function selectFlat(cfg,length,spheres) {
  const pool=[],skipped=[],seen=new Set(),groups=[];
  for(const folder of cfg.flatFolders) {
    const entries=await readdir(folder,{withFileTypes:true});
    for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
      const name=entry.name;
      if (!entry.isFile() || !/^VID_\d{8}_\d{6}_\d+\.mp4$/i.test(name) || name.slice(4,12)!==cfg.date) continue;
      const file=join(folder,name),id=resolve(file).toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      if (seen.size>100) throw Error('Limit selection to 100 MP4 originals');
      const proxy=join(folder,name.replace(/^VID_/i,'LRV_').replace(/\.mp4$/i,'.lrv'));
      try {
        const [o,p]=await Promise.all([probe(file),probe(proxy)]);
        if ([o,p].some(({video})=>video?.side_data_list?.some(s=>Number(s.rotation??0)%360!==0) ||
            Number(video?.tags?.rotate??0)%360!==0)) throw Error('Display rotation not verified for native cuts');
        if (!o.video || !p.video || !Number.isFinite(o.duration+p.duration) || Math.abs(o.duration-p.duration)>.1 ||
            o.video.width*9!==o.video.height*16 || p.video.width*9!==p.video.height*16 ||
            Math.min(o.duration,p.duration)*30<length+16) throw Error('Short or incompatible proxy pair');
        const available=Math.floor(Math.min(o.duration,p.duration)*30)-length-16;
        const candidates=[];
        for (const start of new Set([.1,.5,.85].map(x=>8+Math.round(available*x)))) {
          const images=await sample(proxy,start/30,length/30,true);
          if (images.length<Math.floor(length/10)) continue;
          candidates.push({source:id,file,start,time:clock({file,start}),...describe(images)});
        }
        if (!candidates.length) throw Error('No complete samples');
        groups.push({proxy,starts:candidates.map(c=>c.start)});
        pool.push(...candidates);
      } catch(e) { skipped.push({file,reason:e.message.slice(0,160)}); }
    }
  }
  const count=cfg.count-cfg.sphereCount;
  const pairs=new Set(pool.filter(c=>c.score>1).map(c=>c.source)).size;
  if (pairs<count) throw Error(`Need ${count} usable MP4/LRV pairs, found ${pairs}; skipped ${skipped.length}`);
  const evidence=await runAnalysis({groups,length,network:cfg.network,weights:cfg.weights},'./flat_subjects.py');
  if(evidence.length!==pool.length) throw Error('Subject sample count mismatch');
  pool.forEach((c,i)=>{ c.subjects=evidence[i]; });
  return {skipped,shots:storyShots(pool,count,spheres.map(clock),spheres.map(s=>s.scene)).map(({file,start,score,subjects})=>({file,start,score,subjects}))};
}

export async function autoMovie(input) {
  const parsed=movieSchema.parse(input);
  if (parsed.sphereCount>=parsed.count) throw Error('Leave room for MP4 shots');
  const cfg=await resolveMovie(parsed);
  const flat=JSON.parse(await readFile(cfg.flatTemplate,'utf8'));
  const video=p=>p.tracks.find(t=>t.type===0);
  if (flat.fps!==30 || !/\.mp4$/i.test(video(flat)?.clips[0]?.url)) throw Error('Expected 30 fps flat template');
  const {edges,shots}=await runAnalysis(cfg,'./sphere_director.py');
  const selection=await selectFlat(cfg,Math.max(...edges.slice(1).map((e,i)=>e-edges[i])),shots);
  const timeline=arrange([...shots,...selection.shots],edges);
  const output=cfg.output ?? join(cfg.folder,'MoviePreview');
  const {p}=await prepareSphere({...cfg,output,shots:timeline.filter(s=>s.from)});
  const track=video(p),spheres=[...track.clips];
  track.clips=timeline.map(s=>{
    if (s.from) return spheres.shift();
    const c=video(newProjectFrom(flat,{name:basename(output),projectPath:output,fps:30,aspectRatio:'16:9',sources:[s.file]})).clips[0];
    const right=c.sourceFrames-s.start-s.frames;
    if (!Number.isSafeInteger(right) || right<0) throw Error('Insufficient footage: '+s.file);
    c.leftTrim=c.source_left_trim=s.start;
    c.rightTrim=c.source_right_trim=right;
    c.audio_setting.currentVolume=0;
    return c;
  });
  relayout(p);
  await attachMusic(p,cfg.musicProject);
  const gaps=timeline.slice(1).map((shot,i)=>(clock(shot)-clock(timeline[i])-timeline[i].frames)/30);
  const plan=directTravel(track.clips,p.frames,{...cfg,gaps,tracked:timeline.map(s=>Boolean(s.from))});
  const result=await applyTravel(p,{project:cfg.template,output:cfg.output,...plan});
  return {...result,plan,timeline,skipped:selection.skipped};
}
