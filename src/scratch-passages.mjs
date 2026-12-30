import {z} from 'zod';
import {applyControls} from './native-music.mjs';
import {boundaryNodes} from './scratch-timeline.mjs';
const frame=z.number().int().nonnegative().safe();
export const passagesSchema=z.array(z.object({start:frame,end:frame,retainPercent:frame.max(100),fadeIn:frame,fadeOut:frame}).strict()).min(1).max(256);
const length=c=>c.sourceFrames-c.leftTrim-c.rightTrim;

// Keep in source order. recut handles any subsequent permutation and markers.
export function subset(project,track,album,docs,keep,range){
  const ids=new Set(keep), selected=track.clips.filter(c=>ids.has(c.id));
  if(!ids.size||ids.size!==keep.length||selected.length!==ids.size)throw Error('Unknown or duplicate keep ID');
  if(!range&&(project.markTrimIn!==0||project.markTrimEnd!==project.frames))throw Error('Specify new range for marked subset');
  if(selected.some(c=>c.audio_setting?.audioDetached!==false))throw Error('Detached audio in selection');
  const urls=new Set(selected.map(c=>c.url)),tree=album.album_tree;
  const remaining=docs.filter(d=>urls.has(d.id));
  if(remaining.length!==urls.size)throw Error('Missing selected sidecar');
  docs.splice(0,docs.length,...remaining);
  tree.nodes=tree.nodes.filter(n=>urls.has(n.media_card_uuid));
  const nodes=new Set(tree.nodes.map(n=>n.node_uuid));
  tree.root_uuids=tree.root_uuids.filter(id=>nodes.has(id));
  album.tab_media_uuids=album.tab_media_uuids.filter(url=>urls.has(url));
  for(const key of Object.keys(album.media_card_snapshots))if(!urls.has(key))delete album.media_card_snapshots[key];
  track.clips=selected;
  let cursor=0;
  for(const c of selected){c.startFrame=cursor;cursor+=length(c);}
  project.frames=project.markTrimEnd=cursor;project.markTrimIn=0;
  return selected.map(c=>c.id);
}

// Trim in current clip coordinates. Never interpolate a new boundary key.
export function trimCuts(project,track,requests,range){
  if(!range&&(project.markTrimIn!==0||project.markTrimEnd!==project.frames))throw Error('Specify new range for marked subset');
  const pending=new Map(requests.map(e=>[e.id,e.trim]));
  if(pending.size!==requests.length)throw Error('Duplicate trim');
  let cursor=0;
  for(const c of track.clips){
    const trim=pending.get(c.id);
    if(trim){
      pending.delete(c.id);
      const {start,end}=trim,old=length(c);
      if(end>old||end-start<2||c.source_left_trim!==c.leftTrim||c.source_right_trim!==c.rightTrim||c.default_factor!==1)
        throw Error('Invalid trim or inconsistent source boundaries');
      const keys=c.key_frame_track;
      if(!keys||Object.keys(keys).some(k=>k!=='node_list'))throw Error('Unsupported key track');
      if(trim.boundaries&&!Object.hasOwn(keys,'node_list'))throw Error('Boundary poses require view keys');
      if(Object.hasOwn(keys,'node_list')){
        const nodes=trim.boundaries?boundaryNodes(project,c,trim):keys.node_list;
        if(!Array.isArray(nodes)||nodes.length%2!==1||!c.enable_user_keyframe)throw Error('Unsupported trim keys');
        let first=-1,last=-1;
        for(const [i,n] of nodes.entries()){
          if(i%2){
            if(n.node_type!==1||n.name!==nodes[i-1].name+'-'+nodes[i+1].name)throw Error('Invalid curve link');
          }else{
            if(n.node_type!==0||!n.name||n.state!==7||n.is_headtrack!==0||!Number.isSafeInteger(n.time)||n.time<0||n.time>=old||n.src_time!==c.leftTrim+n.time||(i&&n.time<=nodes[i-2].time))throw Error('Invalid trim key');
            if(n.time===start)first=i;
            if(n.time===end-1)last=i;
          }
        }
        if(first<0||last<=first)throw Error('Trim boundaries must land on existing view keys');
        keys.node_list=nodes.slice(first,last+1);
        for(const n of keys.node_list)if(n.node_type===0)n.time-=start;
      }
      applyControls(c,{},end-start,'video');
      c.leftTrim=c.source_left_trim=c.leftTrim+start;
      c.rightTrim=c.source_right_trim=c.rightTrim+(old-end);
    }
    c.startFrame=cursor;cursor+=length(c);
  }
  if(pending.size)throw Error('Unknown trim target');
  project.frames=project.markTrimEnd=cursor;project.markTrimIn=0;
  return track.clips.map(c=>c.id);
}

// Edges are native clip fades, not a crossfade or a volume automation curve.
export function passageEdits(track,passages,edits){
  const planned=new Map(edits.map(e=>[e.id,e])),covered=new Set();
  if(planned.size!==edits.length)throw Error('Duplicate clip edit');
  for(const {start,end,retainPercent,fadeIn,fadeOut} of passages){
    const clips=track.clips.filter(c=>c.startFrame>=start&&c.startFrame<end),last=clips.at(-1);
    if(!last||clips[0].startFrame!==start||last.startFrame+length(last)!==end)throw Error('Passage must align to clip boundaries');
    for(const c of clips){
      const existing=planned.get(c.id);
      if(existing?.audio||covered.has(c.id))throw Error('Overlapping passage or explicit audio edit');
      covered.add(c.id);
      const audio={volume:Math.round(c.audio_setting?.currentVolume*retainPercent/100),fadeIn:c===clips[0]?fadeIn:0,fadeOut:c===last?fadeOut:0};
      applyControls({...c,audio_setting:{...c.audio_setting}},audio,length(c),'video');
      planned.set(c.id,{id:c.id,...existing,audio});
    }
  }
  return [...planned.values()];
}
