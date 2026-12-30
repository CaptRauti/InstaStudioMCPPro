import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {scanTransitionAssets,setTransition,FRAME_LIMITS} from './transitions.mjs';

export const joinSchema=z.object({prevClip:z.string().uuid(),nextClip:z.string().uuid(),
  resourceId:z.string().uuid(),frames:z.number().int().min(FRAME_LIMITS.minimumFrames).max(FRAME_LIMITS.maximumFrames)}).strict();

// Source payloads have already passed scratchSnapshot containment and hash checks.
export function resolveJoins(project,track,{existingTransitions:mode,transitions},root) {
  const old=track.transitions??[];
  if(!old.length) {
    if(mode) throw Error('No existing transitions');
    return transitions && planJoins(project,track,transitions,root);
  }
  if(!mode) throw Error('Select existingTransitions: preserve, replace or remove');
  if(mode==='replace') {
    if(!transitions) throw Error('Replacement requires transitions');
    return planJoins(project,track,transitions,root);
  }
  if(transitions) throw Error('Use replace to supply transitions');
  if(mode==='remove') return [];
  if(mode!=='preserve'||project.enableEffects!==true) throw Error('Cannot preserve transitions');
  const used=new Set();
  return old.map(entry=>{
    const {prevClip,nextClip,frames,resourceId}=entry;
    joinSchema.parse({prevClip,nextClip,frames,resourceId});
    if(entry.state!==0||entry.type!==2||entry.minimumFrames!==FRAME_LIMITS.minimumFrames||
       entry.maximumFrames!==FRAME_LIMITS.maximumFrames||!fs.statSync(entry.path).size)
      throw Error('Unsupported source transition');
    const index=checkGap(track,entry,used);
    return {index,entry:{...entry,id:randomUUID()}};
  }).sort((a,b)=>a.index-b.index);
}

function checkGap(track,{prevClip,nextClip,frames},used) {
  const index=track.clips.findIndex(c=>c.id===prevClip);
  if(index<0||track.clips[index+1]?.id!==nextClip) throw Error('Require adjacent retained clips in final order');
  if(used.has(index)) throw Error('Duplicate transition gap');
  used.add(index);
  if(track.clips.slice(index,index+2).some(c=>c.sourceFrames-c.leftTrim-c.rightTrim<frames))
    throw Error('Transition exceeds trimmed clip');
  return index;
}

// Validate against final cuts before copying any media. Only indices survive rekeying.
export function planJoins(project,track,requests,root) {
  if(project.enableEffects!==true) throw Error('Project effects not enabled');
  const ratio=project.aspectRatio.replace(':','v');
  const assets=scanTransitionAssets(root), used=new Set();
  return requests.map(request=>{
    const {resourceId}=request;
    const index=checkGap(track,request,used);
    const pair=track.clips.slice(index,index+2);
    const asset=assets.find(a=>a.resourceId===resourceId);
    if(!asset||!asset.payload?.endsWith('.videotransition')||!fs.lstatSync(asset.payload).isFile()||!asset.bytes)
      throw Error('Require installed transition file');
    if(!asset.supportedAspectRatio?.split('|').includes(ratio)) throw Error('Unsupported transition aspect ratio');
    const result=setTransition({clips:pair,transitions:[]},{...request,root});
    if(!result.ok||result.transition.path!==asset.payload) throw Error(result.error||'Transition asset changed');
    return {index,entry:result.transition};
  }).sort((a,b)=>a.index-b.index);
}
