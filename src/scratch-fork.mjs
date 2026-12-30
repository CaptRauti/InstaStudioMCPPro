import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {scratchSnapshot} from './scratch-audit.mjs';
import {readTrajectory} from './deeptrack-bake.mjs';
import {lutSchema,planLuts,copyLuts,lookSchema,selectLook} from './scratch-lut.mjs';
import {motionSchema,transferMotion} from './scratch-motion.mjs';
import {resolveJoins,joinSchema} from './scratch-joins.mjs';
import {serialiseStudioJson} from './insprj-serialise.mjs';
import {applyControls} from './native-music.mjs';
import {planProfile} from './media-profile.mjs';
import {effects,gradeSchema,denoiseSchema,batchGradeSchema,batchGrade} from './scratch-effects.mjs';
import {recut,sweep,orderSchema,rangeSchema,trimSchema,sweepSchema,routeSchema,cameraRoute} from './scratch-timeline.mjs';

import {subset,passagesSchema,passageEdits,trimCuts} from './scratch-passages.mjs';
const raw = z.number().int().nonnegative();
const audio = z.object({volume:raw.max(100).optional(), fadeIn:raw.optional(), fadeOut:raw.optional()})
  .strict().refine(v=>Object.keys(v).length>0);
const directionLock = z.boolean().optional();
export const forkSchema = z.object({path:z.string(), scratch:z.object({root:z.string(),output:z.string(),
  sidecars:z.array(z.string()).min(1).max(32)}).strict(),
  look:lookSchema.optional(),
  batchGrade:batchGradeSchema.optional(),
  transitions:z.array(joinSchema).min(1).max(255).optional(),
  existingTransitions:z.enum(['preserve','replace','remove']).optional().describe('Required only for existing video transitions. Preserve all original gaps, replace the entire list with transitions, or remove all.'),
  keep:orderSchema.optional(),passages:passagesSchema.optional(),order:orderSchema.optional(),range:rangeSchema.optional(),
  clips:z.array(z.object({id:z.string().uuid(),lut:lutSchema.optional(),motion:motionSchema.optional(), trim:trimSchema.optional(),audio:audio.optional(), directionLock,grade:gradeSchema.optional(),denoise:denoiseSchema.optional(),yawSweep:sweepSchema.optional(),route:routeSchema.optional(),insertKeys:z.boolean().optional().describe('Insert missing route waypoints only inside standard curves with constant roll')}).strict()
    .refine(v=>!v.motion||!(v.route||v.yawSweep||v.trim?.boundaries),'Motion conflicts with route, sweep or explicit boundaries')
    .refine(v=>!v.trim?.boundaries||(!v.route&&!v.yawSweep),'Explicit trim poses conflict with route or yawSweep')
    .refine(v=>v.insertKeys===undefined||v.route,'insertKeys requires route')
    .refine(v=>!(v.route&&v.yawSweep),'Choose route or yawSweep')
    .refine(v=>v.lut || v.motion || v.route || v.trim || v.audio || v.grade || v.denoise || v.yawSweep || v.directionLock!==undefined)).max(256).optional(),
  media:z.array(z.object({url:z.string(), directionLock, stitching:z.enum(['ai','optical']).optional()}).strict()
    .refine(v=>v.stitching || v.directionLock!==undefined)).max(32).optional(),
}).strict();

const unix = s=>s.replaceAll('\\','/');
export function tempBase() {
  const base = process.env.HERMES_HOME ? path.join(process.env.HERMES_HOME,'cache','scratch') : os.tmpdir();
  const real = fs.realpathSync.native(base);
  if (process.platform==='win32' && !/^[a-df-z]:[\\/]/i.test(real)) throw Error('Require local temporary storage outside E:');
  return real;
}
function profile(c, opts) {
  const edits = planProfile(c,opts);
  for (const e of edits) c[e.block][e.field] = e.value;
  return edits;
}
function take(map,key) {
  const v=map.get(key);
  if (!map.delete(key)) throw Error('Unknown or duplicate target');
  return v;
}
export function prepareFork({project,docs,album}, {clips=[],media=[],order,range,keep,passages}) {
  const videos=project.tracks.filter(t=>t.type===0);
  const [track]=videos;
  if (videos.length!==1 || track.locked!==false || track.audible!==true || project.tracks.some(t=>t!==track&&t.transitions?.length))
    throw Error('Require one editable audible video track; transitions on other tracks not supported');
  let cursor=0;
  for (const c of track.clips) {
    if (c.state!==0 || c.type!==1 || c.fps!==project.fps || c.startFrame!==cursor || c.source_total_frames!==c.sourceFrames ||
        c.has_set_play_rate_manually!==false || !isDeepStrictEqual(c.play_rate_track,{}) ||
        ![c.sourceFrames,c.leftTrim,c.rightTrim].every(n=>Number.isSafeInteger(n)&&n>=0) || c.sourceFrames<=c.leftTrim+c.rightTrim)
      throw Error('Require contiguous normal-speed clips');
    cursor+=c.sourceFrames-c.leftTrim-c.rightTrim;
  }
  if (cursor!==project.frames) throw Error('Timeline length mismatch');
  const retained=keep&&subset(project,track,album,docs,keep,range);
  const trims=clips.filter(e=>e.trim);
  const trimmed=trims.length?trimCuts(project,track,trims,range):undefined;
  const cut=recut(project,track,order??trimmed??retained,range);
  if(passages)clips=passageEdits(track,passages,clips);
  const byId=new Map(track.clips.map(c=>[c.id,c])), byUrl=new Map(docs.map(d=>[d.id,d]));
  const timeline=clips.map(({id,audio,directionLock,grade,denoise,yawSweep,route,insertKeys,motion})=>{
    const c=take(byId,id);
    const mix=audio && applyControls(c,audio,c.sourceFrames-c.leftTrim-c.rightTrim,'video');
    const transfer=motion&&transferMotion(project,c,readTrajectory(motion).samples,motion.sourceIn,motion.anchor,motion.window,motion.strength);
    return {id,index:track.clips.indexOf(c),mix,transfer,route:route&&cameraRoute(project,c,route,insertKeys),sweep:yawSweep&&sweep(project,c,yawSweep),changes:[...profile(c,{directionLock}),...effects(project,c,grade,denoise)]};
  });
  const sidecars=media.map(({url,...opts})=>{
    const d=take(byUrl,url);
    return {index:docs.indexOf(d),changes:profile(d.projects[0].clip,opts)};
  });
  return {timeline,sidecars,cut};
}
function rekey(c,url,dir) {
  if (!url) throw Error('Source path case mismatch');
  c.id=randomUUID(); c.url=url; c.name=path.basename(url);
  c.deep_track.save_path=dir+'/'+c.id;
  fs.mkdirSync(c.deep_track.save_path,{recursive:true});
}
const save=(file,data)=>fs.writeFileSync(file,data,{flag:'wx'});
export async function forkDraft(args,deps={}) {
  const opts=forkSchema.parse(args);
  const src=await scratchSnapshot(opts.path,opts.scratch,deps);
  const {project,album,docs}=src;
  const edits=prepareFork(src,opts);
  const video=project.tracks.find(t=>t.type===0);
  const gradeIndices=opts.batchGrade&&new Map(video.clips.map((c,i)=>[c.id,i]));
  if(opts.batchGrade) edits.batchGrade=batchGrade(project,video,opts.clips,opts.batchGrade);
  const joins=resolveJoins(project,video,opts);
  const look=opts.look&&selectLook(video,docs,opts.clips,opts.look);
  if(look) edits.look=look.report;
  const luts=planLuts(project,video,look?.requests??opts.clips);
  if(opts.existingTransitions) edits.existingTransitions={mode:opts.existingTransitions,sourceIds:video.transitions.map(t=>t.id)};
  const base=tempBase();
  const rel=path.relative(src.root,base);
  if (!rel || (!rel.startsWith('..'+path.sep) && rel!=='..' && !path.isAbsolute(rel))) throw Error('Temp inside source');
  const size=docs.reduce((n,d)=>n+fs.statSync(d.id).size,0), disk=fs.statfsSync(base);
  if (size+256*1024**2>disk.bavail*disk.bsize) throw Error('Insufficient scratch space');
  src.verify();
  const root=unix(fs.mkdtempSync(path.join(base,'StudioFork-'))), name=path.basename(root);
  const dir=root+'/TimelineProject/'+name, output=root+'/exports', sidecars=[], urls=new Map();
  try {
    fs.mkdirSync(dir,{recursive:true}); fs.mkdirSync(output); fs.mkdirSync(root+'/media');
    save(dir+'/.mcp-built','offline');
    project.id=randomUUID().toUpperCase(); project.name=name; project.projectPath=dir;
    for (const [i,d] of docs.entries()) {
      const old=d.id, url=root+'/media/'+name+'-'+i+path.extname(old);
      fs.copyFileSync(old,url,fs.constants.COPYFILE_EXCL);
      if (fs.statSync(url).size!==fs.statSync(old).size) throw Error('Short copy');
      urls.set(old,url); d.id=url;
      const parent=root+'/FootageProject/'+i, file=parent+'/footage_project.insprj';
      d.selectedId=d.projects[0].id=randomUUID();
      rekey(d.projects[0].clip,url,parent);
      save(file,serialiseStudioJson(d)); sidecars.push(file);
      const snap=album.media_card_snapshots[old]; delete album.media_card_snapshots[old];
      snap.uuid=url; snap.display_name=path.basename(url); album.media_card_snapshots[url]=snap;
    }
    for (const node of album.album_tree.nodes) {
      node.media_card_uuid=urls.get(node.media_card_uuid); node.name=path.basename(node.media_card_uuid);
    }
    album.tab_media_uuids=album.tab_media_uuids.map(s=>urls.get(s));
    for (const track of project.tracks) for (const c of track.clips) rekey(c,urls.get(c.url),dir+'/'+name);
    if(luts.length||opts.clips?.some(e=>e.lut)) edits.luts=copyLuts(root,video,luts);
    if (joins) {
      if(joins.length) fs.mkdirSync(root+'/transitions');
      for (const {entry} of joins) {
        const target=root+'/transitions/'+entry.id+'.videotransition';
        if(fs.statSync(entry.path).size>16*1024**2) throw Error('Transition payload exceeds limit');
        fs.copyFileSync(entry.path,target,fs.constants.COPYFILE_EXCL);
        if(!fs.readFileSync(target).equals(fs.readFileSync(entry.path))) throw Error('Transition payload mismatch');
        entry.path=target;
      }
      video.transitions=joins.map(({index,entry})=>({...entry,prevClip:video.clips[index].id,nextClip:video.clips[index+1].id}));
      edits.transitions=joins.map(({index},i)=>({...video.transitions[i],cutFrame:video.clips[index+1].startFrame}));
    }
    const file=dir+'/'+project.id+'.insproj', scratch={root,output,sidecars};
    save(dir+'/project_album_info.data',JSON.stringify(album,null,4)); save(file,JSON.stringify(project,null,4));
    const copy=await scratchSnapshot(file,scratch,deps);
    src.verify(); copy.verify();
    if (!isDeepStrictEqual([project,album,docs],[copy.project,copy.album,copy.docs])) throw Error('Readback mismatch');
    const list=copy.project.tracks.find(t=>t.type===0).clips;
    for(const edit of edits.batchGrade??[]) edit.newId=list[gradeIndices.get(edit.id)].id;
    edits.cut?.clips.forEach((v,i)=>{const c=list[i];v.newId=c.id;v.sourceStart=c.leftTrim;v.sourceEnd=c.sourceFrames-c.rightTrim;});
    for (const edit of edits.timeline) {
      const c=list[edit.index]; edit.newId=c.id;
      if (edit.mix) {
        const a=c.audio_setting;
        edit.readback={volume:a.currentVolume,fadeIn:a.currentFadeIn,fadeOut:a.currentFadeOut};
      }
    }
    return {path:file,scratch,bytesCopied:size,edits,audit:copy.report,readbackVerified:true,nativeIsolationVerified:false,launched:false};
  } catch (e) { throw Error(`${e.message}; incomplete offline folder: ${root}`); }
}
