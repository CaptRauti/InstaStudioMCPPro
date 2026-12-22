import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { albumInfoFor, clipLength, measuredDoubleSpeed, projectPath, repointDeepTrack } from './project.mjs';
import { inspectFraming } from './native-framing.mjs';

const run = promisify(execFile);
const local = z.string().refine(s => isAbsolute(s) && !/^[\\/]{2}/.test(s) && !s.includes('\0'));
export const portraitDraftSchema = z.object({
  source: local.refine(s => /\.insproj$/i.test(s)),
  output: local.refine(s => /^[a-zA-Z0-9_-]+$/.test(basename(s))),
}).strict();

export function portraitRanges(p) {
  const videos = p.tracks.filter(t => t.type === 0);
  if (p.aspectRatio !== '9:16' || p.isPanoramic || p.fps !== 30 || p.markTrimIn !== 0 ||
      p.markTrimEnd !== p.frames || p.frames > 18000 || videos.length !== 1 ||
      !videos[0].clips.length || videos[0].clips.length > 60 || videos[0].visible === false ||
      p.tracks.some(t => t.transitions?.length || (t.type !== 0 && t.clips.length && t.type !== 2)))
    throw Error('Expected full 9:16 30 fps hard-cut timeline with one video track');
  let cursor = 0;
  const ranges = videos[0].clips.map(c => {
    const rate = measuredDoubleSpeed(c) ? 2 : 1;
    const frames = clipLength(c) * rate;
    if (c.type !== 1 || c.fps !== 30 || c.startFrame !== cursor || c.userRotateDegree ||
        c.srcId || c.resourceId || c.deep_track?.deep_track_list?.length || Object.keys(c.key_frame_track ?? {}).length ||
        (rate === 1 && (c.has_set_play_rate_manually || Object.keys(c.play_rate_track ?? {}).length)) ||
        c.source_total_frames !== rate*c.sourceFrames || c.source_left_trim !== rate*c.leftTrim ||
        c.source_right_trim !== rate*c.rightTrim || ![c.sourceFrames,c.leftTrim,c.rightTrim,frames].every(Number.isSafeInteger) ||
        c.source_left_trim < 6 || c.source_right_trim < 6 || frames <= 0)
      throw Error('Expected simple 1x/2x clip with six spare source frames at each end');
    cursor += frames/rate;
    return { start:(c.source_left_trim-6)/30, count:frames+12, rate };
  });
  if (cursor !== p.frames) throw Error('Timeline duration mismatch');
  return ranges;
}

export async function portraitDraft(args) {
  const {source,output} = portraitDraftSchema.parse(args);
  const p = JSON.parse(await readFile(source,'utf8'));
  const ranges = portraitRanges(p);
  const video = p.tracks.find(t => t.type === 0);
  const geometry = await inspectFraming(p);
  // FFmpeg autorotates upside-down action camera footage before cropping.
  if (geometry.clips.length !== ranges.length || geometry.clips.some(c => c.barRisk !== 'top-bottom' ||
      ![0,180,-180].includes(c.source.rotation) || c.source.width <= c.source.height || c.source.sar !== '1:1'))
    throw Error('Expected square-pixel landscape MP4 sources');
  for (const t of p.tracks.filter(t => t.type === 2)) for (const c of t.clips) {
    if (!local.safeParse(c.url).success || !/\.wav$/i.test(c.url) || !(await stat(c.url)).isFile() ||
        c.startFrame !== 0 || clipLength(c) !== p.frames) throw Error('Expected matching local WAV');
  }
  const dir = resolve(output), media = join(dir,'PortraitMedia');
  await mkdir(dir); // exclusive, never replace an existing project
  await mkdir(media);
  Object.assign(p,{id:randomUUID(),name:basename(dir),projectPath:projectPath(dir)});
  const options = {windowsHide:true,timeout:300000};
  for (const [i,c] of video.clips.entries()) {
    const {start,count,rate} = ranges[i];
    const path = join(media,`Portrait${String(i+1).padStart(2,'0')}.mp4`);
    await run('ffmpeg',['-nostdin','-v','error','-xerror','-n','-ss',String(start),'-protocol_whitelist','file','-f','mov','-i',c.url,
      '-t',String(count/30),'-map','0:v:0','-map','0:a:0','-vf','fps=30,crop=trunc(ih*9/32)*2:ih,scale=1080:1920:flags=lanczos,setsar=1',
      '-c:v','libx264','-preset','fast','-crf','15','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k',path],options);
    const {stdout} = await run('ffprobe',['-v','error','-show_streams','-of','json',path],options);
    const [v,a] = JSON.parse(stdout).streams;
    if (+v.nb_frames !== count || v.width !== 1080 || v.height !== 1920 || a?.codec_type !== 'audio')
      throw Error('Invalid portrait intermediate: '+path);
    Object.assign(c,{name:basename(path),url:projectPath(path),source_total_frames:count,sourceFrames:count/rate,
      source_left_trim:6,source_right_trim:6,leftTrim:6/rate,rightTrim:6/rate});
    if (rate === 2) c.play_rate_track.play_rate_model_list[0].endTime = count;
    repointDeepTrack(c,{projectPath:dir,name:p.name});
  }
  portraitRanges(p);
  const file = join(dir,p.id+'.insproj');
  const album = albumInfoFor({...p,tracks:[video]});
  for (const [path,text] of [[join(dir,'.mcp-built'),'portrait draft'],[join(dir,'project_album_info.data'),JSON.stringify(album,null,4)],[file,JSON.stringify(p,null,4)]]) {
    await writeFile(path,text,{flag:'wx'});
    if (await readFile(path,'utf8') !== text) throw Error('Draft readback failed');
  }
  return {file,media,frames:p.frames,clips:ranges.length,registered:false,studioVerified:false};
}
