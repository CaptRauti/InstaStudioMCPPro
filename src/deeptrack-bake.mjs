import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {DEFAULT_VIEW,DEFAULT_TRANSITION,toRadians,toDegrees} from './keyframes.mjs';
import {tempBase} from './scratch-fork.mjs';

export const bakeSchema=z.object({file:z.string(),database:z.string(),
  framing:z.array(z.object({frame:z.number().int().min(0).max(29999),yaw:z.number().min(-180).max(180),
    tilt:z.number().min(-90).max(90),fov:z.number().min(45).max(120)}).strict()).min(2).max(256).optional(),
  range:z.object({sourceIn:z.number().int().min(0).max(29998),sourceOut:z.number().int().min(2).max(30000),
    timelineStart:z.number().int().min(0).max(2147453647).default(0)}).strict().optional(),
  step:z.number().int().min(1).max(300).optional(),
  yawDegrees:z.number().min(-180).max(180).optional(),
  fovDegrees:z.number().min(45).max(120).optional(),
  toleranceDegrees:z.number().min(0.01).max(10).optional()}).strict();
const wrap=x=>Math.atan2(Math.sin(x),Math.cos(x));
function requireSample(ok,reason){if(!ok) throw Error(reason);}
// Measured single type-1 segment only. The first of the two zero samples
// matches Studio's first key, and the last DB row is outside the segment.
export function trajectory(doc,rows) {
  const p=doc.projects?.[0], c=p?.clip, list=c?.deep_track?.deep_track_list, s=list?.[0];
  requireSample(doc.projects?.length===1 && p.id && doc.selectedId===p.id && doc.id===c?.url && /\.insv$/i.test(c?.url) &&
    c.fps===50 && c.leftTrim===0 && c.rightTrim===0 && c.has_set_play_rate_manually===false && isDeepStrictEqual(c.play_rate_track,{}) &&
    list?.length===1 && s.type===1 && s.fake===false && s.flags===0 && s.auto_cut===undefined && !s.resourceId &&
    s.name && Number.isSafeInteger(s.id) && s.startTime===0 && s.src_start_time===0 && Number.isSafeInteger(s.endTime) &&
    s.endTime>=2 && s.endTime<=30000 && s.src_end_time===s.endTime && c.sourceFrames>=s.endTime &&
    [s.yaw_offset,s.pitch_offset,s.roll_offset].every(n=>n===0),'Unsupported Media segment; need one untrimmed 50 fps type-1 track');
  const end=s.endTime;
  requireSample(rows.length===end+2,'Unexpected sample count');
  for(const [i,[id,t,ms,pan,tilt,roll,fov,distance]] of rows.entries()) {
    requireSample(id===s.id && t===Math.max(0,i-1) && ms===20*t && [pan,tilt,roll,fov,distance].every(Number.isFinite) &&
      Math.abs(pan)<=Math.PI+1e-6 && Math.abs(tilt)<=Math.PI/2 && roll===0 && fov>0 && fov<Math.PI &&
      Math.abs(fov-s.fov)<1e-6 && distance===s.distance && distance>0,'Unexpected database identity, timing or view');
  }
  const samples=[rows[0],...rows.slice(2,-1)].map(([,time,,pan,tilt,roll,fov,distance])=>({time,pan,tilt,roll,fov,distance}));
  const keys=c.key_frame_track?.node_list;
  requireSample(keys?.length===2 && keys.every((k,i)=>{
    const v=samples[i?end-1:0];
    return k.node_type===0 && k.state===3 && k.name===s.name && k.time===v.time && k.src_time===v.time &&
      ['pan','tilt','roll','fov','distance'].every(field=>Math.abs(k[field]-v[field])<1e-6);
  }),'Tracking endpoint mismatch');
  return samples;
}

// Error is measured against linear shortest-arc interpolation, not Studio's renderer.
export function bakeKeys(samples,{step=25,yawDegrees=0,fovDegrees,toleranceDegrees=0.25,framing}={}) {
  const keys=new Set([0,samples.length-1]), pending=[];
  if(framing){
    requireSample(framing[0].frame===0 && framing.at(-1).frame===samples.length-1 &&
      framing.every((p,i)=>!i||(p.frame>framing[i-1].frame && Math.abs(p.yaw-framing[i-1].yaw)<180)),
      'Need ordered local framing points spanning excerpt without ambiguous yaw');
    for(const p of framing)keys.add(p.frame);
    let j=1;
    samples=samples.map((v,i)=>{
      while(i>framing[j].frame)j++;
      const a=framing[j-1],b=framing[j],u=(i-a.frame)/(b.frame-a.frame),s=u*u*(3-2*u);
      const angle=k=>toRadians(a[k]*(1-s)+b[k]*s);
      const tilt=v.tilt+angle('tilt');
      requireSample(Math.abs(tilt)<=Math.PI/2,'Framing tilt crosses pole');
      return {...v,pan:wrap(v.pan+angle('yaw')),tilt,fov:angle('fov')};
    });
  }
  for(let i=0;i<samples.length-1;i+=step)keys.add(i);
  const anchors=[...keys].sort((a,b)=>a-b);
  for(let i=1;i<anchors.length;i++)pending.push([anchors[i-1],anchors[i]]);
  let maxError=0;
  while(pending.length){
    const [i,j]=pending.pop(), a=samples[i], b=samples[j];
    let peak=0,split;
    for(let n=i+1;n<j;n++){
      const u=(n-i)/(j-i), v=samples[n];
      const error=toDegrees(Math.hypot(wrap(v.pan-a.pan-u*wrap(b.pan-a.pan)),v.tilt-a.tilt-u*(b.tilt-a.tilt),
        framing?v.fov-a.fov-u*(b.fov-a.fov):0));
      if(error>peak){peak=error;split=n;}
    }
    if(peak>toleranceDegrees){keys.add(split);pending.push([i,split],[split,j]);}
    else maxError=Math.max(maxError,peak);
  }
  const node_list=[];
  for(const i of [...keys].sort((a,b)=>a-b)){
    const v=samples[i], name=randomUUID(), prev=node_list.at(-1);
    if(prev) node_list.push({...DEFAULT_TRANSITION,name:prev.name+'-'+name});
    node_list.push({...DEFAULT_VIEW,...v,name,src_time:v.time,pan:wrap(v.pan+toRadians(yawDegrees)),
      fov:fovDegrees===undefined?v.fov:toRadians(fovDegrees)});
  }
  return {key_frame_track:{node_list},views:keys.size,maxLinearErrorDegrees:maxError};
}
function snapshot(file,ext,limit){
  const local=process.platform==='win32'?/^[a-z]:[\\/][^:]+$/i.test(file):/^\/(?!\/)/.test(file);
  requireSample(local && path.extname(file).toLowerCase()===ext,'Require explicit absolute local '+ext);
  const stat=fs.lstatSync(file);
  requireSample(stat.isFile() && stat.nlink===1 && stat.size>0 && stat.size<=limit &&
    path.relative(fs.realpathSync.native(file),path.resolve(file))==='','Require detached plain file');
  if(ext==='.db') for(const suffix of ['-wal','-shm','-journal']) requireSample(!fs.existsSync(file+suffix),'Active SQLite companion');
  return fs.readFileSync(file);
}
export function bakeExcerpt(samples,{range,...options}) {
  requireSample(!options.framing||(options.yawDegrees===undefined&&options.fovDegrees===undefined),'Choose framing or static controls');
  const {sourceIn,sourceOut,timelineStart}=range??{sourceIn:0,sourceOut:samples.length,timelineStart:0};
  requireSample(sourceOut<=samples.length && sourceOut-sourceIn>=2,'Range must contain at least two tracked frames and stay within the segment');
  const local=samples.slice(sourceIn,sourceOut).map((v,time)=>({...v,time}));
  const baked=bakeKeys(local,options);
  // Studio stores time relative to the clip but src_time includes the left trim.
  for(const k of baked.key_frame_track.node_list) if(k.node_type===0) k.src_time=sourceIn+k.time;
  const mapping=range?{sourceIn,sourceOut,timelineStart,timelineEnd:timelineStart+local.length,
    keys:baked.key_frame_track.node_list.filter(k=>k.node_type===0).map(k=>({name:k.name,sourceFrame:sourceIn+k.time,timelineFrame:timelineStart+k.time}))}:undefined;
  return {...baked,frames:local.length,mapping};
}
export function readTrajectory({file,database}){
  const media=()=>snapshot(file,'.insprj',4*1024**2), db=()=>snapshot(database,'.db',8*1024**2);
  const raw=media(), bytes=db();
  requireSample(bytes.subarray(0,16).toString()==='SQLite format 3\0','Not SQLite');
  const script=fileURLToPath(new URL('./deeptrack_rows.py',import.meta.url));
  const rows=JSON.parse(execFileSync(process.env.INSTA360_PYTHON || (process.platform==='darwin'?'python3':'python'),['-I','-B',script],{input:bytes,windowsHide:true,timeout:10000,maxBuffer:8*1024**2}));
  const samples=trajectory(JSON.parse(raw),rows);
  requireSample(raw.equals(media()) && bytes.equals(db()),'Tracking snapshot changed');
  return {samples,rowCount:rows.length};
}
export function bakeDeepTrack(args){
  const {file,database,...options}=bakeSchema.parse(args);
  const {samples,rowCount}=readTrajectory({file,database});
  const {key_frame_track,views,maxLinearErrorDegrees,frames,mapping}=bakeExcerpt(samples,options);
  const dir=fs.mkdtempSync(path.join(tempBase(),'StudioKeys-')), output=path.join(dir,'view-track.json');
  const data={fps:50,frames,enable_user_keyframe:true,key_frame_track,...(mapping?{mapping}:{})};
  fs.writeFileSync(output,JSON.stringify(data,null,2),{flag:'wx'});
  const read=JSON.parse(fs.readFileSync(output));
  requireSample(isDeepStrictEqual(read,data),'Track readback failed');
  return {output,rows:rowCount,frames:read.frames,views,transitions:views-1,maxLinearErrorDegrees,
    ...(mapping?{range:{sourceIn:mapping.sourceIn,sourceOut:mapping.sourceOut,timelineStart:mapping.timelineStart,timelineEnd:mapping.timelineEnd}}:{}),
    readbackVerified:true,launched:false,nativePlaybackVerified:false,scope:'Standalone editable key-frame fragment only. No source media access, tracking start or import.'};
}
