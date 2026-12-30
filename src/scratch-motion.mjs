import {z} from 'zod';
import {cameraRoute,bridgeRoute,rangeSchema} from './scratch-timeline.mjs';

export const motionSchema=z.object({mode:z.literal('camera-only'),file:z.string(),database:z.string(),
  sourceIn:z.number().int().min(0).max(29999),
  strength:z.number().min(0).max(1).optional().describe('target-both only: 0 = direct eased path, 1 = full donor deviation (default).'),
  window:rangeSchema.optional().describe('target-both only: post-trim [start,end), existing keys at start and end-1.'),
  anchor:z.enum(['donor','target-start','target-both']).optional().describe('target-start holds first lens. target-both fits movement between two intact window endpoints. Default: donor.')}).strict().describe('Replace manual poses with a saved 50 fps Deep Track camera movement. Detached .insprj and .db paths; sourceIn in donor frames. No subject association or live tracking.');

// Keep wall-clock speed. Never use donor times as target source frame numbers.
export function transferMotion(project,c,samples,sourceIn,anchor='donor',window,strength){
  const fps=project.fps,length=c.sourceFrames-c.leftTrim-c.rightTrim,bridge=anchor==='target-both';
  if(strength!==undefined&&(!bridge||!Number.isFinite(strength)||strength<0||strength>1))
    throw Error('Motion strength needs target-both and a number in [0,1]');
  if(bridge!==(window!==undefined))throw Error('Specify window and target-both together');
  const {start:offset,end:stop}=bridge?rangeSchema.parse(window):{start:0,end:length};
  if(!Number.isSafeInteger(length)||stop>length)throw Error('Window exceeds trimmed clip');
  const count=stop-offset;
  if(!Number.isSafeInteger(fps)||fps<1||fps>120||!Number.isSafeInteger(count)||count<3||count>256)
    throw Error('Motion needs 3–256 frames at an integer 1–120 fps');
  if(c.deep_track?.deep_track_list?.length!==0||c.key_frame_track?.node_list?.some(k=>k.node_type===0&&k.roll!==0))
    throw Error('Motion requires empty tracking and zero roll');
  if(!['donor','target-start','target-both'].includes(anchor))throw Error('Unknown motion anchor');
  const keyAt=t=>c.key_frame_track?.node_list?.find(k=>k.node_type===0&&k.time===t);
  const first=keyAt(offset),last=keyAt(stop-1),base=samples[sourceIn],relative=anchor!=='donor';
  if(relative&&!first||bridge&&!last)throw Error('Missing motion boundary key');
  if(bridge&&Math.abs(last.pan-first.pan)>=Math.PI)throw Error('Ambiguous yaw seam');
  // Downsampling can skip an entire wrap between two output frames.
  const end=sourceIn+Math.ceil((count-1)*50/fps);
  for(let i=sourceIn;i<=end;i++){
    if(!samples[i])throw Error('Motion exceeds donor samples');
    if(i>sourceIn&&Math.abs(samples[i].pan-samples[i-1].pan)>=Math.PI)throw Error('Ambiguous yaw seam');
  }
  const mapping=[],route=[];
  for(let frame=0;frame<count;frame++){
    const ticks=frame*50,lo=sourceIn+Math.floor(ticks/fps),u=(ticks%fps)/fps;
    const a=samples[lo],b=samples[lo+(u?1:0)];
    const degrees=k=>{
      const value=a[k]+(b[k]-a[k])*u;
      return (relative?first[k]+(value-base[k]):value)*180/Math.PI;
    };
    route.push({frame:frame+offset,pan:degrees('pan'),tilt:degrees('tilt'),
      fov:relative?first.fov*180/Math.PI:degrees('fov'),distance:relative?first.distance:a.distance});
    mapping.push({donor:lo+u,source:c.leftTrim+offset+frame,timeline:c.startFrame+offset+frame});
  }
  if(bridge){
    // Ease the donor's endpoint error away, retaining its intermediate deviations.
    const goal={pan:last.pan*180/Math.PI,tilt:last.tilt*180/Math.PI,fov:last.fov*180/Math.PI,distance:last.distance};
    const tail={...route.at(-1)};
    for(const [i,p] of route.entries()){
      const u=i/(count-1),s=u*u*(3-2*u);
      for(const field of Object.keys(goal)){
        const fitted=p[field]+s*(goal[field]-tail[field]);
        const start=route[0][field],direct=start+s*(goal[field]-start);
        p[field]=i===count-1?goal[field]:fitted;
        if(i>0&&i<count-1&&strength<1&&(field==='pan'||field==='tilt'))
          p[field]=direct+strength*(fitted-direct);
      }
    }
    return {mode:'camera-only',anchor,window,strength:strength??1,subjectMatched:false,donorFps:50,fps,mapping,...bridgeRoute(project,c,route)};
  }
  const start=relative&&{pan:first.pan,tilt:first.tilt,fov:first.fov,distance:first.distance};
  const result=cameraRoute(project,c,route,true);
  if(relative){
    // Keep native radians exact across the degree-based route conversion.
    const nodes=c.key_frame_track.node_list;
    Object.assign(nodes[0],start);
    for(const k of nodes)if(k.node_type===0)k.fov=start.fov;
  }
  return {mode:'camera-only',anchor,subjectMatched:false,donorFps:50,fps,mapping,...result};
}
