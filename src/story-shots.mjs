import { shotQuality, fingerprint, similar } from './highlights.mjs';

// Separate upper and lower colours: horizontal pans preserve the setting.
export function describe(frames) {
  const palette=Array(32).fill(0);
  let blueView=0,nightView=0;
  const gray=frames.map(frame=>{
    const luma=new Uint8Array(frame.length/3);
    let blue=0,dark=0,lights=0;
    for(let i=0;i<luma.length;i++) {
      const r=frame[3*i],g=frame[3*i+1],b=frame[3*i+2];
      const y=luma[i]=Math.round(.299*r+.587*g+.114*b);
      if(i>=luma.length/3 && i<luma.length*2/3 && b>r+22 && b>g+5 && y>65) blue++;
      if(y<55) dark++;
      if(y>145 && r>b+25 && r>g+10) lights++;
      const hue=Math.max(r,g,b)-Math.min(r,g,b)<22?0:g>r && g>b?1:b>r?2:3;
      palette[(i>=luma.length/2?16:0)+4*hue+(y>>6)]+=1/(frames.length*luma.length);
    }
    // Broad blue midground or warm lights against a dark background.
    blueView+=Math.min(1,blue*18/luma.length)/frames.length;
    if(dark>luma.length*.45) nightView+=Math.min(1,lights*24/luma.length)/frames.length;
    return luma;
  });
  const ends=[gray.slice(0,3),gray.slice(-3)].map(part=>shotQuality(part));
  const loss=Math.max(...ends.map(q=>q.underexposure+q.overexposure+q.lowDetail));
  // Sky alone is common above a road or plaza. Reward colour extending below
  // the centre, but keep the night-light signal independent of blue coverage.
  const lowerBlue=palette.slice(24,28).reduce((a,b)=>a+b,0);
  const upperBlue=palette.slice(8,12).reduce((a,b)=>a+b,0);
  const reveal=Math.max(nightView,blueView*Math.min(1,lowerBlue/.18,upperBlue/.2));
  return {palette,signature:fingerprint(gray),score:shotQuality(gray).score,loss,reveal};
}

export function storyShots(pool,count,occupied=[],scenes=[]) {
  const usable=pool.filter(c=>c.score>1).sort((a,b)=>a.time-b.time);
  if(new Set(usable.map(c=>c.source)).size<count) throw Error('Not enough distinct usable MP4 sources');
  const chosen=[],peak=Math.max(...usable.map(c=>c.score)),times=[...occupied];
  const first=usable[0].time,last=usable.at(-1).time,span=Math.max(1,last-first);
  const finish=count>=2 && !times.some(t=>t>=last);
  const earliest=new Map();
  for(const c of usable) if(!earliest.has(c.source)) earliest.set(c.source,c.time);
  const cutoff=[...earliest.values()][count-1];
  while(chosen.length<count) {
    let best,value=-Infinity;
    for(const c of usable) {
      if(chosen.some(s=>s.source===c.source)) continue;
      if(finish && (!chosen.length ? c.time<cutoff : c.time>chosen[0].time)) continue;
      const gap=Math.min(1,...times.map(t=>Math.abs(t-c.time)/Math.min(9000,span/count)));
      const novelty=Math.min(1,...chosen.map(s=>similar(c.signature,s.signature)?0:
        c.palette.reduce((sum,v,i)=>sum+Math.abs(v-s.palette[i]),0)*.8));
      // Prefer bookends only if the existing 360 shots don't already cover them.
      const anchor=finish && !chosen.length?(c.time-first)/span:
        chosen.length===1 && !times.some(t=>t<=first)?(last-c.time)/span:0;
      const scenic=(c.reveal??0)*(finish && !chosen.length && c.time>=first+.75*span &&
        times.every(t=>t<c.time)? .85:0);
      const tags=c.subjects;
      let subject=0;
      if(tags?.scene && !['other','uncertain'].includes(tags.scene)) {
        const repeats=scenes.concat(chosen.map(s=>s.subjects?.scene)).filter(v=>v===tags.scene).length;
        subject-=.32*repeats;
      }
      if(tags?.samples===3) {
        if(tags.person>=2) subject+=chosen.some(s=>s.subjects?.person>=2)?-.08:.24;
        if(tags.edgePerson===1) subject-=.16;
        if(tags.edgePerson>=2) subject-=.22;
        if(tags.vehicle>=2 && chosen.some(s=>s.subjects?.vehicle>=2)) subject-=.2;
      }
      const merit=.55*Math.sqrt(c.score/peak)+.4*gap+.65*novelty+.95*anchor+scenic+subject-.65*c.loss;
      if(merit>value) { best=c; value=merit; }
    }
    chosen.push(best);
    times.push(best.time);
  }
  return chosen;
}
