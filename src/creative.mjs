import { readFileSync, statSync } from 'node:fs';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, isAbsolute, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { smartEdit } from './smart-edit.mjs';
import { cutMemory, memoryInput } from './cut-memory.mjs';
import { assetLibrary } from './assets.mjs';
import { scanTransitionAssets, setTransition } from './transitions.mjs';
import { scanInstalledFilters, setFilter } from './filters.mjs';
import { projectPath, repointDeepTrack, clipLength } from './project.mjs';

export function effectLibrary({ previews = false } = {}) {
  const all = assetLibrary().kinds.effect;
  const effects = all.map(({id,files}) => {
    const valid = files.filter(f => !f.includes('__MACOSX') && !basename(f).startsWith('._'));
    const payload = valid.find(f => /\.videofx$/i.test(f) && statSync(f).size > 0);
    let info = {};
    if (payload) try { info = JSON.parse(readFileSync(join(dirname(payload),'info.json'),'utf8')); } catch { /* missing metadata */ }
    return {id,name:id==='DB080BEA-0ED6-4DCE-9CE0-A27DC53C990F'?'Camera Open':info.name || id,ratios:info.supportedAspectRatio?.split('|') ?? [],payload:payload ?? null,
      licensePresent:valid.some(f => f.endsWith('.lic')),cover:valid.find(f => /cover\.webp$/i.test(f))};
  });
  return {entries:all.length,packages:effects.filter(e=>e.payload).length,effects:effects.filter(e=>previews || e.payload),
    note:'Local resources only. Presence does not establish render support.'};
}
const local = z.string().refine(s=>isAbsolute(s) && !/^[\\/]{2}/.test(s));
export const creativeSchema = z.object({source:local.refine(s=>/\.insproj$/i.test(s)),output:local.refine(s=>/^[\w-]+$/.test(basename(s))),
  learnFrom:memoryInput.shape.genre.optional(),
  style:z.enum(['smart','smart-plus','showcase','travel','cinematic','action','clean']), musicFade:z.boolean().default(false),
  title:z.string().trim().min(1).max(28).optional(),outro:z.string().trim().min(1).max(28).optional(),
  effects:z.array(z.object({id:z.string().uuid(),startFrame:z.number().int().nonnegative()})).max(32).optional()});

// Derived from Studio's own Camera Open and Standardtext timeline clips.
export function overlays(p,{title,outro,effects=[]},library) {
  if(!title && !outro && !effects.length) return [];
  if(p.aspectRatio!=='9:16' || p.fps!==30 || p.frames<90 || (title && outro && p.frames<180)) throw Error('Need 9:16, 30 fps and room for 90-frame overlays');
  const track=type=>{
    let t=p.tracks.find(t=>t.type===type);
    if(t && (t.clips.length || t.locked || !t.visible)) throw Error('Overlay track unavailable');
    if(!t){t={type,id:randomUUID(),visible:true,audible:true,locked:false,clips:[],transitions:[],z:1+Math.max(0,...p.tracks.map(t=>t.z))};p.tracks.push(t);}
    return t;
  };
  const base=(startFrame,name,resourceId)=>({id:randomUUID(),name,startFrame,resourceId,ratio:3,fps:30,sourceFrames:90,importTime:Date.now(),
    autocutAlgorithmView:false,autocutBusinessId:'',autocutHashId:'',default_factor:1,has_set_play_rate_manually:false,lastTrimEditTime:0,
    leftTrim:0,rightTrim:0,source_left_trim:0,source_right_trim:0,play_rate_track:{},roughTrimmed:false,srcId:'',subtype:0,
    supplementFrameType:'SupplementFrameTypeNormal',supplement_frame_type:0,userRemovedNextTransition:false,viewEditTime:0});
  if(title || outro){
    const textTrack=track(3);
    // Effects above the text track can mask the title (Camera Open).
    let first=0;
    for(const e of effects) if(e.startFrame<first+90) first=e.startFrame+90;
    if(title && first+90>p.frames-(outro?90:0)) throw Error('No unmasked title interval');
    if(outro && effects.some(e=>e.startFrame+90>p.frames-90)) throw Error('Effect masks outro');
    for(const [text,start] of [[title,first],[outro,p.frames-90]]) if(text) textTrack.clips.push({
      ...base(start,text,'528B6AFF-72F6-4F17-A38D-13AB5775EE30'),text,type:3,online:true,url:'',source_total_frames:90,
      font:'Microsoft YaHei UI',fontSize:72,color:'#ffffff',strokeColor:'#000000',strokeSize:2,strokeable:true,scale:0.8,rotation:0,x:0,y:0});
  }
  const applied=[];
  if(effects.length){
    const fx=track(6);let end=0;
    for(const {id,startFrame} of effects){
      const item=library.find(e=>e.id===id && e.payload && e.licensePresent && e.ratios.includes('9v16'));
      if(!item || startFrame<end || startFrame+90>p.frames) throw Error('Missing, incompatible, overlapping or out-of-range effect: '+id);
      const root=dirname(dirname(item.payload));
      if(basename(root)!=='resource' || basename(dirname(dirname(root)))!==id) throw Error('Unexpected resource layout');
      fx.clips.push({...base(startFrame,item.name,id),type:10,online:false,source_total_frames:0,resourceVersion:basename(dirname(root)),url:projectPath(root)});
      applied.push({id,startFrame,name:item.name});end=startFrame+90;
    }
    p.enableEffects=true;
  }
  return applied;
}
export function autoEffects(p,style,library) {
  if(p.aspectRatio!=='9:16' || style==='clean') return [];
  const clips=p.tracks.find(t=>t.type===0).clips;
  const cues={showcase:[[0,'Camera Open'],[2,'Camera focus'],[4,'Rolling'],[6,'Speed Line1']],
    travel:[[0,'Camera Open'],[4,'Camera focus']],cinematic:[[0,'Camera Open']],action:[[0,'Speed Line1'],[2,'Rolling'],[5,'Speed Line1']]};
  return cues[style].flatMap(([index,name])=>{
    const clip=clips[index], item=library.find(e=>e.name===name && e.licensePresent && e.ratios.includes('9v16'));
    return clip && clipLength(clip)>=96 && item ? [{id:item.id,startFrame:clip.startFrame+(index?6:0)}] : [];
  });
}
export function design(style,clips,assets,looks) {
  const plan=[];
  for(let i=1;i<clips.length;i++) {
    const cut=clips[i].startFrame;
    if(style==='clean') continue;
    const show=style==='showcase', action=style==='action';
    const look=show?looks[i-1]:looks.find(f=>f.id===(action?'HD Fireworks':style==='travel'?'00sLook':'Nostalgic'));
    const use=show?i<=assets.length:action || i%(style==='travel'?2:3)===0;
    const transition=use?assets[(i-1)%assets.length]:null;
    if(use && !transition) throw Error('No matching transition installed');
    if(!show && !look) throw Error('Style LUT not installed');
    plan.push({index:i,cut,look:look?.id,opacity:show?85:action?40:25,transition:transition?.resourceId,name:transition?.name});
  }
  return plan;
}
export async function creativeDraft(args) {
  const options=creativeSchema.parse(args);
  if(options.learnFrom) {
    const result=await cutMemory({action:'recommend',genre:options.learnFrom});
    options.style=result.recommendation??options.style;
  }
  const {source,output,style,musicFade}=options;
  const p=JSON.parse(await readFile(source,'utf8'));
  const tracks=p.tracks.filter(t=>t.type===0), v=tracks[0];
  if(tracks.length!==1 || v.visible===false || v.clips.length<2 || v.transitions?.length || p.fps!==30 || p.isPanoramic || !['9:16','16:9'].includes(p.aspectRatio)) throw Error('Need one visible, hard-cut 30 fps flat track');
  const dir=resolve(output), album=await readFile(join(dirname(source),'project_album_info.data'));
  Object.assign(p,{name:basename(dir),projectPath:projectPath(dir),id:randomUUID()});
  let cursor=0;
  for(const c of v.clips) {
    if(c.startFrame!==cursor || clipLength(c)<12 || c.type!==1 || c.deep_track?.deep_track_list?.length || c.effect_filter?.externfilterId || !/\.mp4$/i.test(c.url) || !local.safeParse(c.url).success || !statSync(c.url).isFile()) throw Error('Expected contiguous unfiltered flat MP4 clips');
    cursor+=clipLength(c); repointDeepTrack(c,{projectPath:dir,name:p.name});
  }
  if(cursor!==p.frames) throw Error('Timeline mismatch');
  const assets=scanTransitionAssets().filter(a=>a.payload && a.hasLicense && a.supportedAspectRatio?.split('|').includes(p.aspectRatio.replace(':','v')));
  const library=effectLibrary().effects, looks=scanInstalledFilters();
  const smart=['smart','smart-plus'].includes(style)?await smartEdit(p,assets,library,looks,options):null;
  const plan=smart?.plan??design(style,v.clips,assets,looks);
  for(const step of plan) {
    const c=v.clips[step.index], prev=v.clips[step.index-1];
    if(step.look) {const r=setFilter(c,{id:step.look,opacity:step.opacity}); if(r.warning) throw Error(r.warning);}
    if(step.transition) {
      if(!(prev.rightTrim>=3 && c.leftTrim>=3)) throw Error('Need three timeline handles per side');
      const r=setTransition(v,{prevClip:prev.id,nextClip:c.id,resourceId:step.transition,frames:6});
      if(!r.ok) throw Error(r.error);
    }
  }
  if(style!=='clean') p.enableEffects=true;
  if(musicFade) {
    const audio=p.tracks.filter(t=>t.type===2).flatMap(t=>t.clips);
    if(audio.length!==1 || audio[0].startFrame!==0 || clipLength(audio[0])!==cursor || cursor<90 || !(audio[0].audio_setting?.maxFadeOut>=45 && audio[0].audio_setting?.maxFadeIn>=15)) throw Error('Need full-length music');
    Object.assign(audio[0].audio_setting,{currentFadeIn:15,currentFadeOut:45});
  }
  options.effects ??= smart?.effects??autoEffects(p,style,library);
  const effects=overlays(p,options,library);
  await mkdir(dir);
  const file=join(dir,p.id+'.insproj');
  for(const [path,data] of [[join(dir,'.mcp-built'),Buffer.from('creative draft')],[join(dir,'project_album_info.data'),album],[file,Buffer.from(JSON.stringify(p,null,4))]]) {
    await writeFile(path,data,{flag:'wx'}); if(!(await readFile(path)).equals(data)) throw Error('Readback mismatch');
  }
  return {file,style,plan,frames:cursor,musicFade,effects,scenes:smart?.scenes,rhythm:smart?.rhythm,studioVerified:false};
}
