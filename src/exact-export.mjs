import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat, lstat, link, mkdtemp, rm, realpath } from 'node:fs/promises';
import { lstatSync, readdirSync } from 'node:fs';
import { isAbsolute, dirname, join, basename, resolve } from 'node:path';
import { z } from 'zod';

const run = promisify(execFile);
const local = s => isAbsolute(s) && !/^[\\/]{2}/.test(s) && !s.includes('\0') &&
  (process.platform !== 'win32' || /^[A-Za-z]:[\\/][^:]*$/.test(s));
const mp4 = z.string().refine(s => local(s) && /\.mp4$/i.test(s));
export const exactSchema = z.object({ file:mp4, output:mp4, frames:z.number().int().min(30).max(108000),
  music:z.string().refine(s=>local(s)&&/\.wav$/i.test(s)).optional() });
export const finalizeSchema = exactSchema.omit({file:true}).strict();
const options = {windowsHide:true,timeout:300000};

async function requireNew(output) {
  if (await lstat(output).catch(e => { if (e.code !== 'ENOENT') throw e; }))
    throw Error('Final output already exists; choose a new MP4 path');
}

export async function prepareFinalization(request, stage, verify) {
  if (stage !== 'full' || verify !== true) throw Error('finalize requires stage=full and verify=true');
  const plan = finalizeSchema.parse(request);
  if (!(await stat(dirname(plan.output))).isDirectory()) throw Error('Expected output directory');
  await requireNew(plan.output);
  if (plan.music) await validateMusic(plan.music,plan.frames);
  return plan;
}

// Fail closed on an unreadable directory, an overwrite, or competing activity.
// Capture immediately before the click; repeat after verification and encoding.
export async function watchFinalSource(dir, name, output) {
  if (!dir || !isAbsolute(dir) || !name || /[\\/:*?"<>|…]|\.\.\./.test(name) || !/^.+\.mp4$/i.test(name))
    throw Error('finalize requires an unambiguous dialog directory and MP4 filename');
  const file = join(dir,name);
  mp4.parse(file);
  const target = join(await realpath(dirname(output)),basename(output));
  if (join(await realpath(dir),name).toLowerCase() === target.toLowerCase())
    throw Error('Final output must differ from the Studio export');
  await requireNew(output);
  const scan = () => new Map(readdirSync(dir).filter(n => /\.(mp4|mov|mkv|m4v)$/i.test(n)).map(n => {
    const s = lstatSync(join(dir,n), {bigint:true});
    return [n, {id:`${s.dev}:${s.ino}`, stamp:`${s.size}:${s.mtimeNs}:${s.ctimeNs}`,
      size:Number(s.size), regular:s.isFile() && s.nlink === 1n}];
  }));
  const before = scan();
  if ([...before.keys()].some(n => n.toLowerCase() === name.toLowerCase()))
    throw Error('Studio export already exists; use a fresh filename');
  let seen;
  return () => {
    const now = scan();
    const source = now.get(name);
    now.delete(name);
    if (now.size !== before.size || [...before].some(([n,s]) =>
      now.get(n)?.id !== s.id || now.get(n)?.stamp !== s.stamp)) throw Error('Ambiguous export output');
    if (!source && !seen) return [];
    if (!source?.regular || (seen && seen !== source.id)) throw Error('Studio export disappeared or was replaced');
    seen = source.id;
    return [{file,name,size:source.size,stamp:source.stamp}];
  };
}

export async function finalizeVerified(reply, plan, candidate, observe) {
  try {
    if (reply.stage !== 'full' || reply.ok !== true || reply.verify?.ok !== true ||
        reply.coverage?.ok !== true || reply.file !== candidate.file ||
        reply.verify.info?.file !== reply.file || reply.coverage.file !== resolve(reply.file))
      throw Error(reply.error || 'Expected a verified full export');
    const unchanged = () => {
      const [current] = observe();
      if (!current || current.file !== candidate.file || current.stamp !== candidate.stamp)
        throw Error('Studio export changed during verification or finalization');
    };
    unchanged();
    const result = await exactExport({...plan,file:reply.file}, unchanged);
    return {...reply,finalize:{ok:true,...result}};
  } catch (e) {
    return {...reply,ok:false,error:`Export finalization failed: ${e.message}`,finalize:{ok:false,error:e.message}};
  }
}
async function probe(path) {
  const {stdout} = await run('ffprobe',['-v','error','-protocol_whitelist','file','-f','mov','-show_streams','-of','json',path],options);
  return JSON.parse(stdout).streams;
}
export function checkTiming(streams,frames,extra) {
  const [v,a] = streams;
  if (streams.length !== 2 || v.codec_name !== 'h264' || v.has_b_frames !== 0 ||
      v.avg_frame_rate !== '30/1' || v.r_frame_rate !== '30/1' || +v.start_time !== 0 ||
      +v.nb_frames !== frames+extra || !(Math.abs(+v.duration-(frames+extra)/30)<1e-6) ||
      a.codec_name !== 'aac' || +a.start_time !== 0 || +a.sample_rate !== 48000 ||
      !(Math.abs(+a.duration-frames/30) <= (extra ? 1/30 : 0.000022)))
    throw Error('Expected 30 fps H.264 without B-frames and matching 48 kHz AAC; check frame count and duration');
}
export async function exactExport(args, beforePublish = null) {
  const {file,output,frames,music} = exactSchema.parse(args);
  await requireNew(output);
  if (!(await stat(file)).isFile()) throw Error('Expected file');
  const streams=await probe(file);
  const extra=Number(streams[0]?.nb_frames)-frames;
  if (extra!==0 && extra!==1) throw Error('Expected target length or one extra frame');
  checkTiming(streams,frames,extra);
  const root=await mkdtemp(join(dirname(output),'.export-'));
  const temp=join(root,'verified.mp4');
  try {
    const result=await encode(file,temp,frames,music);
    beforePublish?.();
    await link(temp,output);
    checkTiming(await probe(output),frames,0);
    return {...result,file:output,removedFrames:extra,musicReplaced:Boolean(music)};
  } finally { await rm(root,{recursive:true,force:true}); }
}
const wav = ['-protocol_whitelist','file','-f','wav'];
async function validateMusic(music,frames) {
  if (!(await stat(music)).isFile()) throw Error('Expected WAV file');
  const {stdout}=await run('ffprobe',['-v','error',...wav,'-show_entries','format=duration','-of','json',music],options);
  if (!(Number(JSON.parse(stdout).format.duration)>=frames/30-1/48000)) throw Error('Music too short');
}
async function encode(file,output,frames,music) {
  const input = ['-nostdin','-v','error','-xerror','-protocol_whitelist','file','-f','mov','-i'];
  const extraInput=[];
  if (music) {
    await validateMusic(music,frames);
    extraInput.push(...wav,'-i',music);
  }
  await run('ffmpeg',[...input,file,...extraInput,'-n','-map','0:v:0','-map',music?'1:a:0':'0:a:0','-c:v','copy','-c:a','aac','-b:a','256k',
    '-af',`aresample=48000,apad,atrim=end_sample=${frames*1600}`,'-t',String(frames/30),'-movflags','+faststart',output],options);
  checkTiming(await probe(output),frames,0);
  const hash = async path => (await run('ffmpeg',[...input,path,'-map','0:v:0','-frames:v',String(frames),'-c','copy','-f','hash','-'],options)).stdout.trim();
  const videoHash = await hash(file);
  if (!/^SHA256=[a-f0-9]{64}$/.test(videoHash) || videoHash !== await hash(output)) throw Error('Video payload mismatch');
  return {file:output,frames,seconds:frames/30,videoHash,audioReencoded:true};
}
