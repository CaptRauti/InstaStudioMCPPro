import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { link, lstat, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';

const run = promisify(execFile);
const fps = 6, size = 160*90;
export const portraitSchema = z.object({
  file: z.string().regex(/\.(mp4|mov|lrv|mkv)$/i).describe('Flat square-pixel video'),
  output: z.string().regex(/\.mp4$/i).describe('New MP4 in an existing directory'),
  start: z.number().finite().nonnegative().default(0),
  duration: z.number().positive().max(600).optional().describe('Seconds; defaults to remaining video, maximum 600'),
  width: z.number().int().min(180).max(2160).multipleOf(18).default(1080),
  framing: z.enum(['auto','motion']).default('auto').describe('Local OpenCV faces and pedestrians with motion fallback, or motion only'),
}).strict();

// Track the centroid of significant luma changes. Leading still frames inherit
// the first motion in their own shot; later still frames hold the last pose.
export function motionTrack(frames) {
  const cuts = [], centers = new Array(frames.length).fill(.5);
  let first = 0, center;
  for (let i=1; i<frames.length; i++) {
    let delta=0, mass=0, moment=0;
    for (let j=0; j<size; j++) {
      const diff = Math.abs(frames[i][j]-frames[i-1][j]);
      delta += diff;
      const weight = Math.max(0,diff-18);
      mass += weight;
      moment += weight*((j%160)+.5);
    }
    if (delta/size > 48) {
      cuts.push(i);
      first=i;
      center=undefined;
    } else if (mass > size*.12) {
      const target = moment/mass/160;
      if (center === undefined) {
        center=target;
        centers.fill(center,first,i);
      } else {
        center += .4*(target-center);
      }
    }
    centers[i]=center ?? .5;
  }
  return { centers:Array.from(frames, (_,i)=>centers[i] ?? .5), cuts };
}

// Same FFmpeg sampling clock as motion, but preserve aspect for the classifiers.
// Only return geometry, never images. Both detectors ship with opencv-python.
const detect = `
import cv2 as cv, numpy as np, subprocess, sys, json
cv.setNumThreads(2)
w,h=map(int,sys.argv[1:3])
face=cv.CascadeClassifier(cv.data.haarcascades+'haarcascade_frontalface_default.xml')
hog=cv.HOGDescriptor()
hog.setSVMDetector(cv.HOGDescriptor_getDefaultPeopleDetector())
rows=[]
with subprocess.Popen(sys.argv[3:],stdout=subprocess.PIPE,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)) as p:
    while True:
        data=p.stdout.read(w*h)
        if not data: break
        img=np.frombuffer(data,np.uint8).reshape(h,w)
        faces=face.detectMultiScale(img,1.1,6,minSize=(24,24))
        people,scores=hog.detectMultiScale(img,winStride=(8,8),scale=1.08)
        row=[dict(kind='face',x=float(x+b/2)/w,width=int(b)/w) for x,y,b,_ in faces]
        row.extend(dict(kind='person',x=float(x+b/2)/w,width=int(b)/w) for (x,y,b,_),s in zip(people,scores) if s>=0.5)
        rows.append(row)
if p.returncode: sys.exit(2)
print(json.dumps(rows))`;

async function subjects(input,source,count) {
  const w=Math.min(640,Math.round(270*source.width/source.height));
  const h=Math.round(w*source.height/source.width);
  if (h<128) return {status:'unsupported-aspect'};
  try {
    const {stdout}=await run('python',['-I','-B','-c',detect,String(w),String(h),'ffmpeg',...input,
      '-vf',`fps=${fps}:round=up,scale=${w}:${h},format=gray`,'-f','rawvideo','-'],
      {windowsHide:true,maxBuffer:8*1024*1024,timeout:300000});
    const rows=JSON.parse(stdout);
    if (!Array.isArray(rows) || rows.length!==count) return {status:'sample-mismatch'};
    return {status:'opencv',rows};
  } catch (e) {
    return {status:e.code==='ENOENT' ? 'python-unavailable' : e.stderr?.includes('ModuleNotFoundError') ? 'dependency-missing' : e.killed ? 'timeout' : 'detector-error'};
  }
}

// Require a nearby repeat in the same shot to suppress isolated false positives.
export function subjectTrack(motion,rows=[]) {
  const centers=motion.centers.slice(), cuts=motion.cuts;
  const counts={face:0,person:0,held:0,motion:0};
  let first=0;
  for (const end of [...cuts,centers.length]) {
    let last=-Infinity, pose;
    for (let i=first;i<end;i++) {
      const candidates=(rows[i] ?? []).filter(d=>[-2,-1,1,2].some(k=>
        i+k>=first && i+k<end && rows[i+k]?.some(b=>b.kind===d.kind && Math.abs(b.x-d.x)<.12)));
      const score=d=>(d.kind==='face' ? 1 : 0)+d.width-.6*Math.abs(d.x-(pose ?? centers[i]));
      const best=candidates.sort((a,b)=>score(b)-score(a))[0];
      if (best) {
        pose=pose===undefined ? best.x : pose+.55*(best.x-pose);
        last=i;
        counts[best.kind]++;
      } else if (i-last<=2) counts.held++;
      else {
        counts.motion++;
        pose=undefined;
      }
      centers[i]=pose ?? centers[i];
    }
    first=end;
  }
  return {centers,cuts,counts};
}

// Interpolate inside each interval, never across scene boundaries. Use a
// relative command file to avoid filter escaping and Windows argv limits.
function commands({centers,cuts}, width, crop) {
  const resets=new Set(cuts);
  const xs=centers.map(c=>Math.max(0,Math.min(width-crop,c*width-crop/2)));
  return xs.map((x,i)=>{
    const next=resets.has(i+1) ? x : xs[i+1] ?? x;
    const begin=Math.floor(i*1e6/fps)/1e6;
    const end=Math.floor((i+1)*1e6/fps)/1e6;
    const expr=`${x.toFixed(3)}+(${((next-x)*fps).toFixed(3)})*(t-${begin})`;
    return `${begin}-${end} crop x ${expr};`;
  }).join('\n');
}

async function video(file) {
  const { stdout } = await run('ffprobe',['-v','error','-select_streams','V:0','-show_entries',
    'stream=width,height,duration,sample_aspect_ratio,nb_frames:stream_side_data=rotation:format=duration','-of','json',file],{windowsHide:true});
  const {streams,format}=JSON.parse(stdout);
  const v=streams[0];
  if (!v) throw new Error('No video stream');
  if (v.sample_aspect_ratio && v.sample_aspect_ratio!=='1:1') throw new Error('Square pixels required');
  if (v.side_data_list?.some(s=>s.rotation%180)) [v.width,v.height]=[v.height,v.width];
  return {...v,duration:Number(v.duration ?? format.duration)};
}

export async function renderPortrait(args) {
  const a=portraitSchema.parse(args);
  const file=resolve(a.file), output=resolve(a.output);
  const existing=await lstat(output).catch(e=>{ if(e.code!=='ENOENT') throw e; });
  if (existing) throw new Error('Output already exists');
  if (!(await stat(file)).isFile()) throw new Error('Expected a local video file');
  const source=await video(file);
  const duration=Math.min(a.duration ?? Infinity, source.duration-a.start);
  if (!(duration>0 && duration<=600)) throw new Error('Select a video interval of at most 600 seconds');
  const crop=2*Math.floor(source.height*9/32);
  if (crop<2 || crop>source.width) throw new Error('Source too narrow for 9:16');
  const height=a.width*16/9;
  const input=['-nostdin','-v','error','-xerror','-n','-ss',String(a.start),'-t',String(duration),'-i',file,'-map','0:V:0'];
  const {stdout}=await run('ffmpeg',[...input,'-vf',`fps=${fps}:round=up,scale=160:90,format=gray`,'-f','rawvideo','-'],
    {windowsHide:true,encoding:'buffer',maxBuffer:64*1024*1024});
  if (!stdout.length || stdout.length%size) throw new Error('Incomplete analysis frames');
  const motion=motionTrack(Array.from({length:stdout.length/size},(_,i)=>stdout.subarray(i*size,(i+1)*size)));
  const detector=a.framing==='motion' ? {status:'disabled'} : await subjects(input,source,motion.centers.length);
  const track=subjectTrack(motion,detector.rows);
  const cwd=await mkdtemp(join(dirname(output),'.portrait-'));
  try {
    await writeFile(join(cwd,'pan.txt'),commands(track,source.width,crop),{flag:'wx'});
    const filter=`sendcmd=f=pan.txt,crop=${crop}:ih,scale=${a.width}:${height},setsar=1`;
    await run('ffmpeg',[...input,'-map','0:a:0?','-vf',filter,'-c:v','libx264','-preset','veryfast','-crf','19',
      '-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','result.mp4'],{cwd,windowsHide:true});
    const temp=join(cwd,'result.mp4');
    const v=await video(temp);
    if (v.width!==a.width || v.height!==height || !(v.duration>0) || Math.abs(v.duration-duration)>.25)
      throw new Error('Portrait output verification failed');
    // Exclusive publication: even a concurrent creator cannot be overwritten.
    await link(temp,output);
    return {ok:true,output,width:v.width,height,duration:v.duration,bytes:(await stat(output)).size,
      samples:track.centers.length,sceneCuts:track.cuts.map(i=>i/fps),
      diagnostics:{framing:a.framing,detector:detector.status,fps,counts:track.counts,
        candidateSamples:detector.rows?.filter(row=>row.length).length ?? null},
      centerRange:[Math.min(...track.centers),Math.max(...track.centers)]};
  } finally {
    await rm(cwd,{recursive:true,force:true});
  }
}
