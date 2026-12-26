import { z } from 'zod';
import { isAbsolute, join, dirname } from 'node:path';
import { copyFile, link, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { mediaCommand } from './highlights.mjs';
import { studioDir } from './studio-path.mjs';

const local = z.string().refine(p => isAbsolute(p) && !/^[/\\]{2}/.test(p) && !p.slice(2).includes(':'));
const file = local.refine(p => /\.(mp4|mov|insv)$/i.test(p));
const camera = z.enum(['Luna','X6','X5','AcePro2']);
const grade = { file, camera:camera.optional(), cube:local.refine(p => /\.cube$/i.test(p)).optional(),
  mode:z.enum(['auto','manual','custom','bypass']).default('auto'),
  matrix:z.enum(['bt709','bt2020']).optional() };
const movie = { ...grade, output:local.refine(p => /\.mp4$/i.test(p)) };
const inspect = {file,at:z.number().nonnegative().default(0)};
export const schemas = {
  detect:{file}, list:{directory:local.optional()}, apply:movie,
  batch:{jobs:z.array(z.object(movie).strict()).min(1).max(50)},
  preview:{...grade,at:inspect.at,output:local.refine(p => /\.png$/i.test(p))},
  audit:inspect, match:{...inspect,reference:file,referenceAt:inspect.at,output:movie.output}
};
const input = ['-protocol_whitelist','file','-f','mov','-i'];
const marker = 'MCP-LUT-Rec709';
export async function list({directory}) {
  const root = directory || (studioDir() && join(studioDir(),'data','i_log'));
  if (!root) throw Error('Specify a local LUT directory');
  const files = (await readdir(root,{withFileTypes:true})).filter(f => f.isFile() && /\.cube$/i.test(f.name));
  return files.map(({name}) => ({cube:join(root,name),camera:camera.options.find(c =>
    name.toLowerCase().startsWith(c.toLowerCase()+'_') && /i-log_to_rec\.?709(?:_v[\d.]+)?\.cube$/i.test(name)) ?? null}));
}
export function identify(tags) {
  const values = pattern => Object.entries(tags).filter(([k]) => pattern.test(k)).map(([,v]) => v.trim());
  const models = values(/^(?:com\.apple\.quicktime\.)?(?:model|camera_model)$/i);
  const profiles = values(/^(?:color_profile|picture_profile|color_mode)$/i);
  const cams = camera.options.filter(c => models.some(m => new RegExp(`^(Insta360 )?${c}( Ultra| Pro)?$`,'i').test(m.replace(/Ace Pro 2/i,'AcePro2'))));
  const converted = tags.comment?.includes(marker) === true;
  return {camera:cams.length === 1 ? cams[0] : null, converted,
    profile:converted ? 'converted' : profiles.length && profiles.every(p => /^i[-_ ]?log$/i.test(p)) ? 'I-Log' :
      profiles.length && profiles.every(p => /^standard$/i.test(p)) ? 'standard' : 'unknown'};
}
export async function detect({file}) {
  if (!(await stat(file)).isFile()) throw Error('Expected local file');
  const p = JSON.parse(await mediaCommand('ffprobe',['-show_streams','-show_format','-of','json',...input,file]));
  const videos = p.streams.filter(s => s.codec_type === 'video');
  const v = videos[0];
  if (!v) throw Error('No video');
  const tags = {...p.format.tags,...v.tags};
  const info = identify(tags);
  for (const t of [p.format.tags,v.tags]) {
    const other = identify(t ?? {});
    if (other.converted) Object.assign(info,other);
    if (other.camera && other.camera !== info.camera) info.camera = null;
    if (other.profile === 'standard' && info.profile === 'I-Log') info.profile = 'unknown';
  }
  return {...info,flatCandidate:videos.length === 1 && !/\.insv$/i.test(file),pixels:v.pix_fmt,
    matrix:v.color_space,transfer:v.color_transfer,seconds:Number(v.duration ?? p.format.duration),frames:Number(v.nb_frames)};
}
async function select(a,info) {
  if (!info.flatCandidate) throw Error('Stitch and reframe first without applying a LUT');
  if (a.mode === 'bypass') return null;
  if (info.converted) throw Error('Already converted');
  if (a.mode === 'custom') {
    if (!a.cube) throw Error('Specify a local cube');
    return a.cube;
  }
  if (a.cube || info.profile === 'standard' || (a.camera && info.camera && a.camera !== info.camera)) throw Error('Profile or camera conflict');
  if (a.mode === 'auto' && (info.profile !== 'I-Log' || !info.camera)) throw Error('Missing explicit I-Log and model tags; confirm manually');
  const model = a.mode === 'manual' ? a.camera : info.camera;
  if (!model) throw Error('Specify camera');
  const matches = (await list({})).filter(r => r.camera === model);
  if (matches.length !== 1) throw Error('Need exactly one matching Studio LUT; otherwise use custom');
  return matches[0].cube;
}
async function render(a,preview=false,correction) {
  const info = await detect(a);
  const cube = await select(a,info);
  if (!preview && !cube && !correction) return {output:a.file,bypassed:true};
  const dir = await mkdtemp(join(dirname(a.output),'.grade-'));
  const dest = join(dir,preview ? 'frame.png' : 'render.mp4');
  try {
    if (cube) {
      if (!(await stat(cube)).isFile()) throw Error('Expected LUT file');
      await copyFile(cube,join(dir,'input.cube'));
    }
    const matrix = a.matrix ?? (info.matrix === 'bt2020nc' ? 'bt2020' : 'bt709');
    const rgb = `scale=in_color_matrix=${matrix},format=gbrp16le`;
    const effect = correction ?? (cube ? 'lut3d=file=input.cube:interp=tetrahedral' : 'null');
    const filter = preview ? `${rgb},scale=800:-2,split[before][src];[src]${effect}[after];[before][after]hstack,format=rgb24` :
      `${rgb},${effect},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p10le`;
    const options = preview ? ['-frames:v','1','-update','1'] : ['-map','0:a:0?','-c:a','aac','-b:a','192k',
      '-c:v','libx265','-preset','fast','-crf','17','-tag:v','hvc1','-colorspace','bt709','-color_trc','bt709',
      '-color_primaries','bt709','-color_range','tv','-fps_mode','passthrough','-metadata',`comment=${marker}`];
    await mediaCommand('ffmpeg',['-nostdin','-xerror','-n',...(preview ? ['-ss',String(a.at)] : []),...input,a.file,
      '-map','0:v:0','-map_metadata','-1','-vf',filter,...options,dest],dir);
    if (!(await stat(dest)).size) throw Error('Empty output');
    if (!preview) {
      const out = await detect({file:dest});
      if (!out.converted || out.pixels !== 'yuv420p10le' || out.matrix !== 'bt709' || !(out.seconds > 0) ||
          !(Math.abs(out.seconds-info.seconds)<.15) || (info.frames && out.frames !== info.frames)) throw Error('Render verification failed');
    }
    await mediaCommand('ffmpeg',['-nostdin','-xerror','-abort_on','empty_output','-i',dest,'-f','null','-']);
    await link(dest,a.output);
    return {output:a.output,cube,matrix};
  } finally { await rm(dir,{recursive:true,force:true}); }
}
export const apply = a => render(a);
export const preview = a => render(a,true);
export async function batch({jobs}) {
  const results = [];
  for (const job of jobs) {
    try { results.push(await apply(job)); }
    catch (e) { results.push({error:e.message,file:job.file}); }
  }
  return {ok:results.every(r => !r.error),results};
}
export async function audit({file,at}) {
  if (!(await detect({file})).flatCandidate) throw Error('Flat video required');
  const pixels = await mediaCommand('ffmpeg',['-nostdin','-ss',String(at),...input,file,'-frames:v','1','-vf','scale=320:180','-pix_fmt','rgb24','-f','rawvideo','-']);
  if (pixels.length !== 320*180*3) throw Error('No sample');
  const mean = [0,0,0]; let dark=0,bright=0;
  pixels.forEach((v,i) => { mean[i%3]+=v; dark+=Number(v<=1); bright+=Number(v>=254); });
  return {at,meanRGB:mean.map(x => x*3/pixels.length),shadowFraction:dark/pixels.length,highlightFraction:bright/pixels.length};
}
export async function match(a) {
  const source = await audit(a), ref = await audit({file:a.reference,at:a.referenceAt});
  const delta = ref.meanRGB.map((x,i) => Math.max(-.1,Math.min(.1,(x-source.meanRGB[i])/255)));

  const correction = 'colorbalance='+delta.map((d,i) => `${'rgb'[i]}m=${d.toFixed(5)}`).join(':');
  return {...await render({...a,mode:'bypass'},false,correction),delta,after:await audit({file:a.output,at:a.at})};
}
