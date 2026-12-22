import {readFile,access} from 'node:fs/promises';
import {resolve,basename} from 'node:path';
import {feedbackTimeline,publish} from './native-feedback.mjs';
import {newProjectFrom,clipLength} from './project.mjs';

// Replace complete shots without moving the music or retiming spherical keys.
export async function mixedCut({project,flatTemplate,replacements,output}) {
  const [p,flat]=await Promise.all([project,flatTemplate].map(async f=>JSON.parse(await readFile(f,'utf8'))));
  const {video}=feedbackTimeline(p);
  const dir=resolve(output),name=basename(dir);
  if(!/^[\w-]+$/.test(name)||flat.fps!==30||!replacements.length||replacements.length>=video.clips.length) throw Error('Invalid mixed cut');
  const seen=new Set();
  for(const {index,url,start} of replacements){
    const old=video.clips[index];
    if(!Number.isInteger(index)||!old||seen.has(index)||!Number.isSafeInteger(start)||start<0||!/^\w:[/\\].+\.mp4$/i.test(url)) throw Error('Invalid replacement');
    seen.add(index);
    await access(url);
    const model=flat.tracks.find(t=>t.type===0&&t.clips.length)?.clips[0];
    if(!/\.mp4$/i.test(model?.url)) throw Error('Expected flat template');
    const draft=newProjectFrom(flat,{name,projectPath:dir,fps:30,aspectRatio:'16:9',sources:[url]});
    const c=draft.tracks.find(t=>t.type===0&&t.clips.length).clips[0];
    const right=c.sourceFrames-start-clipLength(old);
    if(!Number.isSafeInteger(right)||right<0) throw Error('Insufficient footage');
    c.leftTrim=c.source_left_trim=start;
    c.rightTrim=c.source_right_trim=right;
    c.startFrame=old.startFrame;
    c.audio_setting.currentVolume=0;
    if(clipLength(c)!==clipLength(old)) throw Error('Duration mismatch');
    video.clips[index]=c;
  }
  for(const c of video.clips) await access(c.url);
  return publish(p,video,dir,project);
}
