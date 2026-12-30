import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { newProjectFrom, readProject, writeProject, relayout, repointDeepTrack } from './project.mjs';
import { addKeyframe, keyframeNodes, toRadians } from './keyframes.mjs';
import { setTransition, scanTransitionAssets } from './transitions.mjs';
import { checkProject } from './preflight.mjs';

const absolute = z.string().refine(p => isAbsolute(p) && !p.includes('\0'), 'Expected absolute path');
export const draftSchema = z.object({
  planFile:absolute, viewsFile:absolute, flatTemplate:absolute, sphericalTemplate:absolute,
  output:absolute, hardCuts:z.boolean().default(false),
  uniqueNames:z.boolean().optional().describe('Append a fresh run identifier to Tour/Reel and their tracking paths. Does not isolate Studio preferences or register projects.')
}).strict();
const frame = z.number().int().nonnegative().safe();
const length = z.number().int().positive().safe();
const shot = z.object({
  url:absolute.refine(p => /\.(mp4|insv)$/i.test(p)), startFrame:frame, frames:length,
  sourceIn:frame, sourceOut:length, speed:z.number().min(.8).max(1.25),
  gain:z.number().min(0).max(1), hasAudio:z.boolean()
});
const planSchema = z.object({
  kind:z.literal('edit-plan'), fps:z.literal(30), music:absolute.nullish(),
  timelines:z.array(z.object({
    aspect:z.enum(['16:9','9:16']), frames:length.max(18000), clips:z.array(shot).min(1).max(60),
    transitions:z.array(z.object({centerFrame:frame,frames:length.max(30)})).max(59)
  })).min(1).max(2)
});
const selectedSchema = z.array(z.object({
  original:absolute.refine(p => /\.insv$/i.test(p)), lens:z.union([z.literal(0),z.literal(1)]),
  keys:z.array(z.tuple([frame,z.number().min(-180).max(180),z.number().positive().lt(180)])).min(1)
})).max(12);
const sourceKey = p => process.platform==='win32' ? resolve(p).toLowerCase() : resolve(p);
const json = async file => JSON.parse(await readFile(file,'utf8'));

export async function createDraft(args) {
  const {planFile,viewsFile,...options}=draftSchema.parse(args);
  return nativeDraft({...options,plan:await json(planFile),views:(await json(viewsFile))?.selected});
}

// Only create new directories. Never modify a source project or registry.
export async function nativeDraft({plan, views, flatTemplate, sphericalTemplate, output, hardCuts=false, uniqueNames=false}) {
  plan=planSchema.parse(plan);
  const selected=new Map(), aspects=new Set();
  for (const v of selectedSchema.parse(views)) {
    const key=sourceKey(v.original);
    if (selected.has(key)) throw Error('Duplicate selected view: '+key);
    if (v.keys.some(([at],i)=>i && at<=v.keys[i-1][0])) throw Error('Unordered lens keys: '+key);
    selected.set(key,v);
  }
  for (const t of plan.timelines) {
    if (aspects.has(t.aspect)) throw Error('Duplicate aspect: '+t.aspect);
    aspects.add(t.aspect);
    if (t.transitions.length && t.transitions.length!==t.clips.length-1) throw Error('Transition count mismatch');
    let cursor=0;
    for (const [i,s] of t.clips.entries()) {
      if (s.startFrame!==cursor) throw Error('Invalid startFrame at clip '+i);
      // Both source and timeline endpoints round independently to whole frames.
      if (s.sourceOut<=s.sourceIn || Math.abs(s.sourceOut-s.sourceIn-s.frames*s.speed)>1+s.speed+.001)
        throw Error('Invalid source range: '+s.url);
      if (/\.insv$/i.test(s.url) && !selected.has(sourceKey(s.url))) throw Error('Missing lens path: '+s.url);
      cursor+=s.frames;
      if (t.transitions[i] && t.transitions[i].centerFrame!==cursor) throw Error('Transition cut mismatch');
    }
    if (cursor!==t.frames) throw Error('Runtime mismatch');
  }
  const flat = await readProject(flatTemplate), sphere = await readProject(sphericalTemplate);
  const video = d => d.tracks?.find(t=>t.type===0);
  if (flat.fps!==30 || sphere.fps!==30 || !/\.mp4$/i.test(video(flat)?.clips?.[0]?.url) ||
      !/\.insv$/i.test(video(sphere)?.clips?.[0]?.url)) throw Error('Expected matching 30 fps templates');
  const useFold=!hardCuts && plan.timelines.some(t=>t.transitions.length);
  const asset = useFold && scanTransitionAssets().find(a=>a.name==='Fold change:L-R' && a.payload);
  if (useFold && !asset) throw Error('Transition not installed');
  const root = await mkdtemp(join(resolve(output),'StudioDraft-'));
  try {
    return await build({root,plan,flat,sphere,video,selected,hardCuts,asset,uniqueNames});
  } catch (error) {
    await rm(root,{recursive:true,force:true});
    throw error;
  }
}

export function checkDraftReadback(saved,file) {
  const main=saved.tracks.find(track=>track.type===0);
  if (!main) throw Error(`Missing video track in ${file}`);
  for (const [index,track] of saved.tracks.entries()) {
    if (track===main) continue;
    if (![track.clips,track.transitions].every(items=>Array.isArray(items) && items.length===0))
      throw Error(`Expected empty extra track ${index} in ${file}`);
  }
  const check=checkProject(saved,{file});
  if (check.ok!==true) {
    const errors=check.violations.filter(v=>v.severity==='error');
    throw Error(`Draft preflight failed for ${file}: ${JSON.stringify(errors)}`);
  }
  return check;
}

async function build({root,plan,flat,sphere,video,selected,hardCuts,asset,uniqueNames}) {
  const reports=[];
  for (const t of plan.timelines) {
    const name=(t.aspect==='16:9'?'Tour':'Reel')+(uniqueNames ? '-'+basename(root).slice('StudioDraft-'.length) : '');
    const dir=join(root,name);
    await mkdir(dir);
    const opts={name,projectPath:dir,fps:30,aspectRatio:t.aspect};
    const data=newProjectFrom(flat,{...opts,sources:[]});
    const track=video(data), adjustments=[];
    for (const s of t.clips) {
      const dual=/\.insv$/i.test(s.url);
      const c=video(newProjectFrom(dual?sphere:flat,{...opts,sources:[s.url]})).clips[0];
      // The template's split-clip source is not part of this new test timeline.
      if (uniqueNames) c.srcId='';
      const max=c.sourceFrames-s.frames;
      if (!(max>=0) || s.sourceIn>=c.sourceFrames || s.sourceOut>c.sourceFrames+1) throw Error('Insufficient footage: '+s.url);
      const start=Math.min(max,Math.max(0,Math.round((s.sourceIn+s.sourceOut-s.frames)/2)));
      c.leftTrim=c.source_left_trim=start;
      c.rightTrim=c.source_right_trim=max-start;
      if (!c.audio_setting?.supportAudio || c.audio_setting.audioDetached) throw Error('Unsupported audio');
      c.audio_setting.currentVolume=s.hasAudio?Math.round(s.gain*100):0;
      repointDeepTrack(c,{projectPath:data.projectPath,name});
      if (dual) {
        const v=selected.get(sourceKey(s.url));
        for (let j=0;j<=6;j++) {
          const time=Math.round((s.frames-1)*j/6);
          const [,yaw,fov]=v.keys[Math.round((v.keys.length-1)*j/6)];
          const pan=((yaw+(v.lens===0?180:0)+540)%360)-180;
          addKeyframe(c,{time,srcTime:start+time,pan:toRadians(pan),tilt:0,roll:0,fov:toRadians(fov)});
        }
      }
      adjustments.push({url:s.url,plannedSpeed:s.speed,actualSpeed:1,startDelta:start-s.sourceIn,endDelta:start+s.frames-s.sourceOut});
      track.clips.push(c);
    }
    relayout(data);
    const transitions=hardCuts?[]:t.transitions;
    for (const [i,tr] of transitions.entries()) {
      if (track.clips[i+1].startFrame!==tr.centerFrame) throw Error('Cut mismatch');
      const result=setTransition(track,{prevClip:track.clips[i].id,nextClip:track.clips[i+1].id,frames:tr.frames,resourceId:asset.resourceId});
      if (!result.ok) throw Error(result.error);
    }
    if (data.frames!==t.frames) throw Error('Runtime mismatch');
    const file=join(dir,data.id+'.insproj');
    await writeFile(join(dir,'.mcp-built'),'offline draft',{flag:'wx'});
    await writeProject(file,data,{backup:false});
    const saved=await readProject(file), v=video(saved), check=checkDraftReadback(saved,file);
    const album=JSON.parse(await readFile(join(dir,'project_album_info.data'),'utf8'));
    if (JSON.stringify(saved)!==JSON.stringify(data) || saved.markTrimIn!==0 || saved.markTrimEnd!==t.frames ||
        v.clips.some((c,i)=>!album.media_card_snapshots[c.url] || c.startFrame!==t.clips[i].startFrame ||
          c.sourceFrames-c.leftTrim-c.rightTrim!==t.clips[i].frames) || v.transitions.length!==transitions.length)
      throw Error('Readback mismatch');
    reports.push({file,frames:saved.frames,clips:v.clips.length,transitions:v.transitions.length,keys:v.clips.reduce((n,c)=>n+keyframeNodes(c).length,0),check,adjustments});
  }
  const limitations=['No Studio acceptance','1x centered trims','Approximate lens orientation and FOV','No native music or portrait tracking'];
  limitations.push(asset?'Fold instead of dissolve':'Hard cuts only');
  const audit=join(root,'audit.json');
  const text=JSON.stringify({reports,hardCuts,musicReferenceOnly:plan.music,limitations},null,2);
  await writeFile(audit,text,{flag:'wx'});
  if (await readFile(audit,'utf8')!==text) throw Error('Audit readback mismatch');
  return {root,reports,hardCuts,limitations,audit};
}
