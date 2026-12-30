import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
const frame=z.number().int().nonnegative();
export const rangeSchema=z.object({start:frame,end:frame}).strict();
export const orderSchema=z.array(z.string().uuid()).min(1).max(256);
const angle=z.number().min(-180).max(180);
export const sweepSchema=z.object({from:angle,to:angle}).strict();
const length=c=>c.sourceFrames-c.leftTrim-c.rightTrim;

// Called after checking continuity; never detach audio from its video.
export function recut(project,track,order,range){
  if(!order&&!range)return;
  if(typeof project.markTrimVisible!=='boolean'||!Number.isSafeInteger(project.frames))throw Error('Missing native marker fields');
  if(!range&&(project.markTrimIn!==0||project.markTrimEnd!==project.frames))throw Error('Specify a range when reordering a marked subset');
  if(range&&(range.start>=range.end||range.end>project.frames))throw Error('Invalid timeline range');
  if(order){
    const clips=new Map(track.clips.map(c=>[c.id,c]));
    if(clips.size!==track.clips.length||order.length!==clips.size||new Set(order).size!==order.length||order.some(id=>!clips.has(id)))
      throw Error('Order must contain each original clip ID exactly once');
    if(track.clips.some(c=>c.audio_setting?.audioDetached!==false))throw Error('Require attached audio for reordering');
    track.clips=order.map(id=>clips.get(id));
    let cursor=0;
    for(const c of track.clips){c.startFrame=cursor;cursor+=length(c);}
  }
  if(range){project.markTrimIn=range.start;project.markTrimEnd=range.end;project.markTrimVisible=true;}
  return {start:project.markTrimIn,end:project.markTrimEnd,clips:track.clips.map(c=>({id:c.id,start:c.startFrame,frames:length(c)}))};
}

// Apply a smoothstep yaw offset, retaining authored motion and all curve nodes.
function viewTrack(project,c){
  const nodes=c.key_frame_track?.node_list,last=length(c)-1;
  if(project.isPanoramic!==false||!c.url.toLowerCase().endsWith('.insv')||c.enable_user_keyframe!==true||
    !Array.isArray(nodes)||nodes.length<5||nodes.length%2!==1||nodes[0].time!==0||nodes.at(-1).time!==last)
    throw Error('Require a flat-output INSV with at least three editable keys spanning the clip');
  const keys=[];
  for(const [i,n] of nodes.entries()){
    if(i%2){
      if(n.node_type!==1||n.name!==nodes[i-1].name+'-'+nodes[i+1].name) throw Error('Invalid curve link');
      continue;
    }
    if(n.node_type!==0||n.state!==7||n.is_headtrack!==0||!n.name||!Number.isSafeInteger(n.time)||
       n.src_time!==n.time+c.leftTrim||(i&&n.time<=nodes[i-2].time)||!Number.isFinite(n.pan))throw Error('Invalid view key');
    keys.push(n);
  }
  return keys;
}
export function sweep(project,c,{from,to}){
  const changes=[],last=length(c)-1;
  for(const [i,n] of viewTrack(project,c).entries()){
    const u=n.time/last, pan=n.pan+(from+(to-from)*u*u*(3-2*u))*Math.PI/180;
    if(Math.abs(pan)>Math.PI|| (i&&Math.abs(pan-changes.at(-1).pan)>=Math.PI))throw Error('Ambiguous yaw seam');
    changes.push({node:n,pan});
  }
  for(const {node,pan} of changes)node.pan=pan;
  return {from,to,keys:changes.length};
}

export const routeSchema=z.array(z.object({frame,pan:angle,tilt:z.number().min(-90).max(90),
  fov:z.number().min(1).max(178),distance:z.number().min(0).max(1.8)}).strict()).min(2).max(256);

// Build a replacement list off to the side. Never split an authored curve.
function subdivide(c,missing){
  const nodes=c.key_frame_track.node_list,out=[nodes[0]];
  let j=0;
  for(let i=1;i<nodes.length;i+=2){
    const left=nodes[i-1],curve=nodes[i],right=nodes[i+1];
    if(missing[j]<right.time){
      const standard={node_type:1,point1X:.5,point1Y:.5,point2X:.5,point2Y:.5,type:1,name:curve.name};
      if(!isDeepStrictEqual(curve,standard))throw Error('Cannot split custom curve');
      for(const key of [left,right]){
        if(!z.string().uuid().safeParse(key.name).success||Object.keys(key).length!==12||left.roll!==right.roll)
          throw Error('Cannot interpolate unknown view fields or changing roll');
      }
      while(missing[j]<right.time){
        const time=missing[j++],key={...left,name:randomUUID(),time,src_time:c.leftTrim+time};
        out.push({...curve,name:out.at(-1).name+'-'+key.name},key);
      }
      out.push({...curve,name:out.at(-1).name+'-'+right.name},right);
    }else out.push(curve,right);
  }
  if(j!==missing.length)throw Error('Unplaced camera keys');
  return out;
}
function manualKeys(project,c,route){
  const r=c.dewarp_setting?.fov_distance_range,keys=viewTrack(project,c);
  const times=new Set(keys.map(k=>k.time));
  if(project.aspectRatio!=='16:9'||c.stab_setting?.enableStab!==true||times.size!==keys.length||
     new Set(keys.map(k=>k.name)).size!==keys.length||keys.some(k=>k.auto_fov!==0||![k.tilt,k.roll,k.distance,k.fov].every(Number.isFinite)))
    throw Error('Require stabilized 16:9 manual view keys');

  if(![r?.min_fov,r?.max_fov,r?.min_distance,r?.max_distance].every(Number.isFinite)||
     route.some(p=>p.fov<r.min_fov||p.fov>r.max_fov||p.distance<r.min_distance||p.distance>r.max_distance))
    throw Error('Route exceeds native lens bounds or bounds missing');
  return keys;
}
const edges=routeSchema.min(1).max(2);
export const trimSchema=rangeSchema.extend({boundaries:edges.optional().describe('Explicit poses only for missing first/last retained frames, pre-trim local time')});
export function boundaryNodes(project,c,{start,end,boundaries}){
  const poses=edges.parse(boundaries),keys=manualKeys(project,c,poses);
  const missing=[start,end-1].filter(t=>!keys.some(k=>k.time===t));
  if(start<0||end>length(c)||end-start<2||!isDeepStrictEqual(missing,poses.map(p=>p.frame)))
    throw Error('Supply only missing boundary poses in order');
  const nodes=subdivide(c,missing);
  let prev;
  for(const k of nodes){
    if(k.node_type!==0||k.time<start||k.time>=end)continue;
    const pose=poses.find(p=>p.frame===k.time);
    if(pose){
      for(const field of ['pan','tilt','fov'])k[field]=pose[field]*Math.PI/180;
      k.distance=pose.distance;
    }
    if(prev&&Math.abs(k.pan-prev.pan)>=Math.PI)throw Error('Ambiguous yaw seam');
    prev=k;
  }
  return nodes;
}
// Dense bridge: validate before splicing, never rewrite the two original anchors.
export function bridgeRoute(project,c,input){
  const route=routeSchema.min(3).parse(input),keys=manualKeys(project,c,route);
  const start=route[0].frame,end=route.at(-1).frame,times=new Set(keys.map(k=>k.time));
  if(!times.has(start)||!times.has(end)||route.some((p,i)=>p.frame!==start+i))throw Error('Bridge requires dense frames between existing keys');
  if(route.some((p,i)=>i&&Math.abs(p.pan-route[i-1].pan)>=180))throw Error('Ambiguous yaw seam');
  const inserted=route.map(p=>p.frame).filter(t=>!times.has(t));
  const nodes=subdivide(c,inserted);
  for(const k of nodes){
    if(k.node_type!==0||k.time<=start||k.time>=end)continue;
    const pose=route[k.time-start];
    k.pan=pose.pan*Math.PI/180;k.tilt=pose.tilt*Math.PI/180;
    k.fov=pose.fov*Math.PI/180;k.distance=pose.distance;
  }
  c.key_frame_track.node_list=nodes;
  return {keys:keys.length+inserted.length,waypoints:route.length,inserted,sourceFrames:route.map(p=>p.frame+c.leftTrim)};
}
export function cameraRoute(project,c,input,insertKeys=false){
  const route=routeSchema.parse(input);
  let keys=manualKeys(project,c,route);
  const times=new Set(keys.map(k=>k.time));
  if(route[0].frame!==0||route.at(-1).frame!==keys.at(-1).time||
     route.some((p,i)=>(!insertKeys&&!times.has(p.frame))||(i&&p.frame<=route[i-1].frame)))throw Error('Route needs ordered key times spanning clip');
  if(route.some((p,i)=>i&&Math.abs(p.pan-route[i-1].pan)>=180))throw Error('Ambiguous yaw seam');
  const inserted=route.map(p=>p.frame).filter(t=>!times.has(t));
  if(inserted.length){
    const node_list=subdivide(c,inserted);
    keys=viewTrack(project,{...c,key_frame_track:{node_list}});
    c.key_frame_track.node_list=node_list;
  }
  let j=1;
  for(const k of keys){
    while(k.time>route[j].frame)j++;
    const a=route[j-1],b=route[j],u=(k.time-a.frame)/(b.frame-a.frame),s=u*u*(3-2*u);
    const value=f=>u===1?b[f]:a[f]+s*(b[f]-a[f]);
    for(const f of ['pan','tilt','fov'])k[f]=value(f)*Math.PI/180;
    k.distance=value('distance');
  }
  return {keys:keys.length,waypoints:route.length,inserted,sourceFrames:keys.map(k=>k.src_time)};
}
