import {pulse} from './rhythm.mjs';
import {nativeAccent} from './motion-cut.mjs';

// Generated 48 kHz stereo WAV only. Average six stereo pairs per 8 kHz sample.
export function musicGrid(wav){
  const samples=new Int16Array((wav.length-44)/24);
  for(let i=0;i<samples.length;i++){
    let sum=0;
    for(let j=0;j<24;j+=2) sum+=wav.readInt16LE(44+24*i+j);
    samples[i]=Math.round(sum/12);
  }
  const grid=pulse(samples);
  if(!grid.bpm) throw Error('No reliable steady beat');
  return grid;
}

export function beatEdit(track,frames,{phase,bpm},speed=false){
  if(!track||track.locked||!bpm) throw Error('Expected unlocked video and beat grid');
  const clips=structuredClone(track.clips), period=Math.round(6000/bpm)*.3;
  const nearest=f=>Math.round(30*phase+period*Math.round((f-30*phase)/period));
  const length=c=>c.sourceFrames-c.leftTrim-c.rightTrim;
  // Keep the entire tracked source window available. Never extend a tracked shot.
  let states=[{offset:0,cost:0,path:[0]}];
  for(const [i,c] of clips.entries()){
    const end=c.startFrame+length(c), last=i===clips.length-1;
    if(c.fps!==30||c.sourceFrames!==c.source_total_frames||c.leftTrim!==c.source_left_trim||c.rightTrim!==c.source_right_trim||
       c.has_set_play_rate_manually||Object.keys(c.play_rate_track??{}).length||Object.keys(c.key_frame_track??{}).length||
       (!i&&c.startFrame!==0)||end!==(last?frames:clips[i+1].startFrame)) throw Error('Unsupported video timing');
    const tracked=c.deep_track?.deep_track_list?.length||/\.insv$/i.test(c.url);
    const delta=nearest(end)-end;
    const choices=last?[0]:[...new Set([0,delta])];
    states=choices.map(offset=>states.filter(s=>{
      const diff=offset-s.offset;
      return !diff||(length(c)+diff>=48&&Math.abs(diff)<=12&&diff<=(tracked?0:c.rightTrim));
    }).map(s=>({offset,cost:s.cost+(offset===delta?0:100)+Math.abs(offset),path:[...s.path,offset]})).sort((a,b)=>a.cost-b.cost)[0]).filter(Boolean);
  }
  const shifts=states[0].path;
  let moved=0, accents=0;
  for(const [i,c] of clips.entries()){
    c.startFrame+=shifts[i];
    c.source_right_trim=c.rightTrim+=shifts[i]-shifts[i+1];
    if(shifts[i]!==shifts[i+1]&&c.audio_setting){
      const a=c.audio_setting,limit=Math.min(300,Math.floor(length(c)/2));
      if(a.currentFadeIn>limit||a.currentFadeOut>limit) throw Error('Fade exceeds new clip');
      a.maxFadeIn=a.maxFadeOut=limit;
    }
    if(shifts[i]) moved++;
    if(speed&&/\.mp4$/i.test(c.url)&&!c.deep_track?.deep_track_list?.length&&nativeAccent(c,nearest(c.startFrame+length(c)/2))) accents++;
  }
  if(!moved||speed&&!accents) throw Error('No safe cut shifts or speed accents');
  track.clips=clips;
  return {moved,accents,bpm};
}
