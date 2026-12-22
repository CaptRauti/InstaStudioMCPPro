import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { probeMedia } from './export-verify.mjs';

const run = promisify(execFile);
const side = 160, size = side * side;

// Square sampling normalizes each axis independently. Count symmetric dark margins,
// not dark scene interiors. Exclude fades rather than declaring them full frames.
export function assess(bytes, rate = 2) {
  let head = 0, tail = 0;
  if (bytes.length % size) throw Error('Incomplete frame sample');
  const samples = bytes.length / size, areas = [];
  for (let offset = 0; offset < bytes.length; offset += size) {
    const rows = new Uint16Array(side), cols = new Uint16Array(side);
    let lit = 0;
    for (let i = 0; i < size; i++) {
      if (bytes[offset+i] <= 20) continue;
      rows[Math.floor(i/side)]++; cols[i%side]++; lit++;
    }
    if (lit <= size * 0.001) {
      if (head === offset / size) head++;
      tail++;
    } else tail = 0;
    if (lit < size * 0.05) continue;
    const span = counts => {
      let edge = 0;
      while (edge < side/2 && counts[edge] <= 2 && counts[side-1-edge] <= 2) edge++;
      return 1-2*edge/side;
    };
    areas.push(span(rows)*span(cols));
  }
  areas.sort((a,b)=>a-b);
  const bars = areas.filter(x=>x<0.92).length;
  const status = areas.length < Math.max(3, samples/2) ? 'unknown'
    : bars >= 0.8*areas.length ? 'bars' : bars > 0.1*areas.length ? 'mixed' : 'full';
  const blackStartSeconds = head / rate, blackTailSeconds = tail / rate;
  const longBlackEdge = Math.max(head, tail) >= 2 && Math.max(blackStartSeconds, blackTailSeconds) >= 1;
  return { ok: status==='full' && !longBlackEdge, status, samples, usable: areas.length, bars,
    blackStartSeconds, blackTailSeconds, longBlackEdge,
    medianActiveArea: areas[Math.floor(areas.length/2)] ?? null };
}

async function sample(path, rate, count, start = 0, cuda = false) {
  const seek = start > 0 ? ['-ss',start.toFixed(6)] : [];
  const {stdout} = await run('ffmpeg', ['-nostdin','-v','error','-xerror','-protocol_whitelist','file',
    ...(cuda?['-hwaccel','cuda','-hwaccel_output_format','cuda']:[]),
    ...seek,'-i',path,'-map','0:v:0','-an','-vf',cuda
      ? `scale_cuda=${side}:${side}:format=nv12,hwdownload,format=nv12,fps=${rate}`
      : `fps=${rate},scale=${side}:${side}:flags=area`,
    '-frames:v',String(count),'-pix_fmt','gray','-f','rawvideo','-'],
    {encoding:'buffer',windowsHide:true,timeout:cuda?360000:900000,maxBuffer:5*1024*1024});
  if(cuda && stdout.length!==count*size) throw Error('Incomplete GPU sample');
  return assess(stdout, rate);
}

export async function auditFrames({file}) {
  const path = resolve(file);
  if (!/\.(mp4|mov|m4v|mkv)$/i.test(path) || !(await stat(path)).isFile()) throw Error('Expected local video file');
  const {width,height,duration} = probeMedia(path) ?? {};
  if (!(width && height && Number.isFinite(duration) && duration>0)) throw Error('Video could not be probed');
  const edgeRate = 8, windowSeconds = 4, count = edgeRate * windowSeconds;
  const info = {file:path,width,height,duration};
  if (duration <= 2 * windowSeconds) {
    const rate = Math.min(12, Math.max(edgeRate, 8/duration));
    return {...info,...await sample(path,rate,180),edgeRate:rate,blackStartCapped:false,blackTailCapped:false};
  }
  // Keep the border vote uniformly weighted. Sparse middle samples cannot
  // measure black duration; only count runs touching the actual outer edges.
  const rate=Math.min(2,180/duration);
  let body;
  info.decoder='cpu';
  if(duration>120 && width>=3000) {
    try { body=await sample(path,rate,180,0,true); info.decoder='cuda'; }
    catch { info.decoder='cpu-fallback'; }
  }
  body ??= await sample(path,rate,180);
  if(duration>120 && body.samples!==180) throw Error('Incomplete body sample');
  const head = await sample(path,edgeRate,count);
  const tail = await sample(path,edgeRate,count,duration-windowSeconds);
  if (head.samples !== count || tail.samples !== count) throw Error('Incomplete edge sample');
  const {blackStartSeconds} = head, {blackTailSeconds} = tail;
  const longBlackEdge = Math.max(blackStartSeconds,blackTailSeconds) >= 1;
  return {...info,...body,edgeRate,blackStartSeconds,blackTailSeconds,longBlackEdge,
    blackStartCapped:blackStartSeconds===windowSeconds,blackTailCapped:blackTailSeconds===windowSeconds,
    ok:body.status==='full' && !longBlackEdge};
}
