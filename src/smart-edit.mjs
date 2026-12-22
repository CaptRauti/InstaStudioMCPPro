import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import { clipLength, measuredDoubleSpeed } from './project.mjs';
import { analyzeRhythm } from './rhythm.mjs';

export function chooseEdits(clips, scores, rhythm, assets, library, looks, options) {
  const plan=[],effects=[];
  const plus=options.style==='smart-plus';
  const fold=assets.filter(t=>t.name.startsWith('Fold change:'));
  const beat=rhythm?.bpm ? 1800/rhythm.bpm : 0, origin=(rhythm?.phase??0)*30;
  let last=-240;
  const scenes=clips.map((clip,i)=>{
    const s=scores[i],prev=scores[i-1],cut=clip.startFrame;
    const protectedShot=s.faceFrames>0, warm=s.warm>=0.18, fast=s.motion>=7;
    const scene={...s,index:i,cut,protectedShot,warm,fast};
    const step={index:i,cut};
    if(!protectedShot && s.light>=55 && s.light<=195){
      if(warm && looks.some(l=>l.id==='Nostalgic')) Object.assign(step,{look:'Nostalgic',opacity:plus?23:14});
      if(i && !prev.faceFrames && fold.length && clips[i-1].rightTrim>=3 && clip.leftTrim>=3 &&
         (Math.abs(s.light-prev.light)>12 || warm!== (prev.warm>=0.18) || fast!== (prev.motion>=7))) {
        const t=fold[Number(s.light<prev.light)%fold.length];Object.assign(step,{transition:t.resourceId,name:t.name});
      }
      const earliest=cut+(i?4:0),end=cut+clipLength(clip)-3;
      const start=beat?Math.round(origin+Math.ceil((earliest-origin)/beat)*beat):earliest;
      const focus=plus && !fast && (!i || prev.faceFrames || warm!==(prev.warm>=0.18));
      const name=focus || (!warm && s.motion<2)?'Camera focus':!warm && s.motion>=9?'Speed Line1':null;
      const item=library.find(e=>e.name===name && e.licensePresent && e.ratios.includes('9v16'));
      if(!options.effects && item && start-last>=240 && start+90<=end && !(options.outro && i===clips.length-1)) {
        effects.push({id:item.id,startFrame:start});last=start;scene.fx=name;scene.fxFrame=start;
      }
    }
    plan.push(step);return scene;
  });
  return {scenes,plan,effects,rhythm};
}

export async function smartEdit(p,assets,library,looks,options) {
  const clips=p.tracks.find(t=>t.type===0).clips;
  if(p.aspectRatio!=='9:16' || p.frames>9000 || clips.length>60) throw Error('Smart needs a 9:16 timeline up to 5 minutes / 60 shots');
  const shots=clips.map(c=>{
    const rate=measuredDoubleSpeed(c)?2:1;
    if(c.fps!==30 || !Number.isInteger(c.source_left_trim) || c.source_left_trim<0 || c.userRotateDegree ||
      (rate===1 && (c.has_set_play_rate_manually || Object.keys(c.play_rate_track??{}).length))) throw Error('Unsupported source timing or rotation');
    return {path:c.url,start:c.source_left_trim/30,seconds:clipLength(c)*rate/30};
  });
  const {stdout}=await promisify(execFile)('python',['-I','-B',fileURLToPath(new URL('./scene-score.py',import.meta.url)),JSON.stringify(shots)],{windowsHide:true,timeout:300000});
  const scores=JSON.parse(stdout);
  if(scores.length!==clips.length) throw Error('Incomplete scene analysis');
  const music=p.tracks.filter(t=>t.type===2 && t.audible!==false).flatMap(t=>t.clips);
  const [m]=music;
  const rhythm=music.length===1 && m.startFrame===0 && m.leftTrim===0 && isAbsolute(m.url) && !/^[\\/]{2}/.test(m.url) && /\.wav$/i.test(m.url)
    ?await analyzeRhythm({music:m.url,cuts:[],seconds:p.frames/30}):null;
  return chooseEdits(clips,scores,rhythm,assets,library,looks,options);
}
