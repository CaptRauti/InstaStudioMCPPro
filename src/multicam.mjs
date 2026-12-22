import { basename, dirname, join, resolve } from "node:path";
import { mediaCommand, probe, scoreFrames } from "./highlights.mjs";

// Interpret filename times as local wall-clock coordinates, not UTC capture metadata.
export function capture(file) {
  const match = /^VID_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)(?:_00)?_\d+\.(mp4|insv)$/i.exec(basename(file));
  if (!match) throw new Error("Expected timestamped VID original: " + file);
  const [,y,m,d,h,min,s,ext] = match;
  const start = Date.UTC(+y,+m-1,+d,+h,+min,+s)/1000;
  const dual = ext.toLowerCase() === "insv";
  let proxy = basename(file).replace(/^VID_/i,"LRV_").replace(/\.\w+$/, ".lrv");
  if (dual) proxy = proxy.replace(/_00_(\d+\.lrv)$/, "_01_$1");
  return { file, start, dual, proxy: join(dirname(file),proxy) };
}

// Signed offset to add to the second camera's estimated source time.
export function correlate(a,b,radius) {
  let best = -1, lag = 0;
  const scores = [];
  for (let k=-radius;k<=radius;k++) {
    let xy=0,xx=0,yy=0;
    for (let i=radius;i<a.length-radius;i++) {
      const x=a[i], y=b[i+k]; xy+=x*y; xx+=x*x; yy+=y*y;
    }
    const r=xx && yy ? Math.abs(xy)/Math.sqrt(xx*yy) : 0;
    scores.push(r);
    if (r>best) { best=r; lag=k; }
  }
  const other = scores.reduce((v,r,i)=>Math.abs(i-radius-lag)>10 ? Math.max(v,r) : v,0);
  return { lag, peak: +best.toFixed(3), distinct: best>0.18 && best-other>0.045 && Math.abs(lag)<radius };
}

async function audio(file,at) {
  const bytes=await mediaCommand("ffmpeg",["-nostdin","-ss",String(at),"-protocol_whitelist","file","-i",file,"-t","6","-vn","-ac","1","-af","highpass=f=180","-ar","2000","-f","s16le","pipe:1"]);
  if (bytes.length<23900) throw new Error("Incomplete audio window");
  return new Int16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
}

async function lensScores(file,at) {
  const raw=await mediaCommand("ffmpeg",["-nostdin","-ss",String(at),"-protocol_whitelist","file","-i",file,"-t","3","-an","-vf","fps=3,scale=192:96,format=gray","-f","rawvideo","pipe:1"]);
  const size=192*96, n=Math.floor(raw.length/size);
  if (n<6) throw new Error("Incomplete lens samples");
  return [0,1].map(side=>{
    const frames=Array.from({length:n},(_,i)=>{
      const rows=[];
      for(let y=21;y<75;y++) {const p=i*size+y*192+side*96+21; rows.push(raw.subarray(p,p+54));}
      return Buffer.concat(rows);
    });
    return +scoreFrames(frames).toFixed(2);
  });
}

export async function multicam({sources}) {
  const clips=[], skipped=[], pairs=[];
  for (const file of new Set(sources.map(f=>resolve(f)))) {
    try {
      const c=capture(file), p=await probe(c.proxy), original=await probe(file);
      if (!p.video || !original.video || !Number.isFinite(p.duration+original.duration) || Math.abs(p.duration-original.duration)>0.15)
        throw new Error("Proxy duration mismatch or no video");
      clips.push({...c,duration:Math.min(p.duration,original.duration),audio:p.audio,layout:p.video.width/p.video.height});
    } catch(e) { skipped.push({file,reason:e.message}); }
  }
  for (const a of clips.filter(c=>!c.dual)) for (const b of clips.filter(c=>c.dual)) {
    const start=Math.max(a.start,b.start), end=Math.min(a.start+a.duration,b.start+b.duration), overlap=end-start;
    if(overlap<12) continue;
    const pair={flat:a.file, dual:b.file, flatIn:start-a.start, dualIn:start-b.start, overlap, sync:"clock-only"};
    pairs.push(pair);
    try {
      if(a.audio && b.audio) {
        pair.windows=[];
        for(const t of [0.5,overlap-6.5]) {
          const x=await audio(a.proxy,pair.flatIn+t), y=await audio(b.proxy,pair.dualIn+t);
          const n=Math.min(x.length,y.length);
          pair.windows.push(correlate(x.subarray(0,n),y.subarray(0,n),2000));
        }
        const [x,y]=pair.windows;
        if(x.distinct && y.distinct && Math.abs(x.lag-y.lag)<=40) {
          pair.sync="audio-candidate"; pair.dualOffsetSeconds=(x.lag+y.lag)/4000;
        }
      }
      if(b.layout===2) {
        const at=pair.dualIn+overlap/2-1.5+(pair.dualOffsetSeconds??0);
        const scores=await lensScores(b.proxy,at);
        pair.preview={at,proxy:b.proxy,scores,preferredHalf:scores[0]>=scores[1]?"left":"right"};
      }
    } catch(e) {pair.warning=e.message;}
  }
  return {clips:clips.length,skipped,pairs,note:"Flat/INSV overlaps >=12s. Search +/-1s. Clock-only is not synchronized. Half scores measure motion/detail, not calibrated view angles. Stitching required."};
}
