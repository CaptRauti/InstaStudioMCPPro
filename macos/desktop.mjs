import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute, join, delimiter } from 'node:path';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { status, inspect, readTimeline } from './inspect.mjs';
import * as color from '../src/ilog.mjs';
import { tracking } from '../src/capabilities.mjs';
import { forkSchema, forkDraft } from '../src/scratch-fork.mjs';
import { bakeSchema, bakeDeepTrack } from '../src/deeptrack-bake.mjs';
import { inspectProfile } from '../src/media-profile.mjs';
import { gpxCoverage } from '../src/gpx.mjs';
import { probe, highlights } from '../src/highlights.mjs';
import { analyzeRhythm } from '../src/rhythm.mjs';
import { startMontage, montageStatus, batch, selection } from '../src/montage.mjs';
import { tourPreview, previewSchema } from '../src/tour-preview.mjs';
import { directorMode, modeSchema } from '../src/director-mode.mjs';
import { privacy, privacySchema } from '../src/privacy.mjs';
import { dialogue, dialogueSchema } from '../src/dialogue.mjs';

const run = promisify(execFile);
const mac = process.platform === 'darwin';
if (mac) {
  process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(delimiter);
  process.env.INSTA360_PYTHON ||= 'python3';
}
const server = new McpServer({ name:'insta-studio-mcp-macos', version:'2.3.0-rc.1' });
function tool(name, description, inputSchema, fn, readOnlyHint=false) {
  server.registerTool(name,{description,inputSchema,annotations:{readOnlyHint}},async input => {
    try { return {content:[{type:'text',text:JSON.stringify(await fn(input))}]}; }
    catch (e) { return {isError:true,content:[{type:'text',text:String(e.message).slice(-1200)}]}; }
  });
}
const file = z.string().refine(isAbsolute,'Absolute local path required');
async function application() {
  if (!mac) return null;
  for (const app of [process.env.STUDIO_APP,'/Applications/Insta360 Studio.app',join(homedir(),'Applications','Insta360 Studio.app')]) {
    if (!app || !isAbsolute(app) || !app.endsWith('.app')) continue;
    if (await stat(join(app,'Contents','Info.plist')).then(s=>s.isFile(),()=>false)) return app;
  }
  return null;
}
async function available(exe,args) {
  try { await run(exe,args,{timeout:15000}); return true; } catch { return false; }
}
tool('studio_status','Check host, Studio bundle marker and local media dependencies.',{},async()=>{
  const {platform,arch,node,bundleMarker}=await status();
  const [ffmpeg,ffprobe,opencv]=await Promise.all([available('ffmpeg',['-version']),available('ffprobe',['-version']),available(process.env.INSTA360_PYTHON||'python',['-c','import cv2'])]);
  return {platform,arch,node,bundleMarker,ffmpeg,ffprobe,opencv,nativeStudioExport:false,canRequestOpen:!!await application()};
},true);
tool('studio_open_media','Ask macOS to open local camera media in Studio, in background. Does not verify import.',{file},async({file})=>{
  const app=await application();
  if (!app) throw Error('Requires macOS and a Studio app bundle');
  if (!/\.(mp4|mov|insv|insp|lrv)$/i.test(file) || !(await stat(file)).isFile()) throw Error('Expected local camera media');
  await run('/usr/bin/open',['-g','-a',app,file],{timeout:15000});
  return {requested:true,importVerified:false};
});
tool('studio_timeline_summary','Count tracks, clips, transitions and view keyframes from a copied timeline .insproj, up to 16 MiB.',{file},({file})=>inspect(file),true);
tool('studio_media_probe','Read local media stream metadata.',{file},({file})=>probe(file),true);
tool('studio_highlights','Rank shots in flat footage.',{...selection.shape,diverse:z.boolean().optional(),transition:z.number().min(0).max(5).optional()},highlights,true);
tool('studio_music_beats','Estimate audio pulse and nearest beats.',{music:file,seconds:z.number().min(4).max(600).optional(),cuts:z.array(z.number().nonnegative()).max(1000).optional()},analyzeRhythm,true);
tool('studio_montage','Render local flat MP4 jobs with FFmpeg. Use fresh output names.',{jobs:batch,background:z.boolean().optional()},startMontage);
tool('studio_montage_status','Check or cancel an active render in this session.',{id:z.string().uuid(),cancel:z.boolean().optional()},montageStatus);
tool('studio_tour_preview','Plan or render reviewed flat footage to new outputs.',previewSchema.shape,tourPreview);
tool('studio_director_mode','Use clear only after human review. Only use music with confirmed rights. Plan or render alternate cuts with QC.',modeSchema,directorMode);
tool('studio_privacy','Detect or pixelate people and faces. Silent output. Review manually; detection may miss people.',privacySchema,privacy);
tool('studio_dialogue','Estimate speech or mix ducked music with dialogue retained. Confirm rights only on explicit approval.',dialogueSchema,dialogue);
for (const [name,key,description,readOnly] of [
  ['ilog_detect','detect','Check explicit profile metadata; unknown is not Standard.',true],
  ['lut_list','list','List local cubes in an explicit directory.',true],
  ['lut_preview','preview','Compare original and LUT in a new PNG. Supply an explicit cube.'],
  ['lut_apply','apply','Grade flat footage to a new HEVC file. Supply a cube in custom mode.'],
  ['lut_batch','batch','Process flat clips sequentially. Review individual results.'],
  ['color_audit','audit','Measure RGB means and clipping of one frame.',true],
  ['color_match','match','Approximate SDR midtone match to a reference in a new MP4.']
]) tool('studio_'+name,description,key==='list'?{directory:file}:color.schemas[key],color[key],readOnly);
tool('studio_deeptrack_read','Read saved segments, not live tracking.',{path:file,offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(200).optional()},async a=>tracking(await readTimeline(a.path),a.offset,a.limit),true);
tool('studio_deeptrack_bake','Convert saved tracking to temporary view-track JSON.',bakeSchema.shape,bakeDeepTrack);
tool('studio_media_profile','Inspect a copied JSON .insprj and preview changes without writing.',{file,index:z.number().int().nonnegative().optional(),directionLock:z.boolean().optional(),stitching:z.enum(['ai','optical']).optional()},a=>inspectProfile(a),true);
tool('studio_scratch_fork','Edit a self-contained scratch copy only. No Studio registration, import or export.',forkSchema.shape,a=>forkDraft(a,{prefs:()=>({paths:{}}),lookup:async()=>({})}));
tool('studio_gpx_coverage','Compare GPX with probed video duration. Include a timezone in videoStart.',{
  video:file,file,videoStart:z.string().datetime({offset:true}),offsetMs:z.number().int().min(-86400000).max(86400000).optional(),
  maxGapMs:z.number().int().positive().optional(),profile:z.boolean().optional(),window:z.object({fromMs:z.number().nonnegative(),toMs:z.number().positive()}).optional()
},async a=>gpxCoverage(a,(await probe(a.video)).duration),true);
await server.connect(new StdioServerTransport());
