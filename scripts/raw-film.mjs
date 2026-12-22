// Run from a fresh process. Never resubmit an import, drag or generation click.
import {nativeAutoEdit as edit,selectOrImport} from '../src/auto-edit.mjs';
import {listProjects,projectsRoot,stopStudio,studioProcess} from '../src/pipeline.mjs';
import {checkOutput} from '../src/safe-stage.mjs';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {soundtrackSchema} from '../src/native-music.mjs';
import {layersSchema} from '../src/title-layers.mjs';

const schema=z.object({folders:z.array(z.string()).min(1).max(8),day:z.string().regex(/^\d{8}$/),limit:z.number().int().min(3).max(15).default(4),copyName:z.string().regex(/^Safe[A-Za-z]{4,12}$/),output:z.string().regex(/^[A-Za-z]:[\\/][^:]+\.mp4$/i),resolution:z.enum(['1080p','4K']).default('1080p'),soundtrack:soundtrackSchema.optional(),layers:layersSchema.optional(),allowRestart:z.literal(true)}).strict();
let stage='preflight';
async function waitFor(target,ms){
  const end=Date.now()+ms;
  let state;
  do {
    ({state}=await edit({action:'status'}));
    if(state===target) return;
    if(['blocked','confirmation','tutorial','unavailable'].includes(state)) break;
    await delay(2000);
  } while(Date.now()<end);
  throw Error(`Expected ${target}, got ${state}. Inspect Studio before retrying.`);
}
async function main(){
  if(!process.argv[2]||process.argv.length>4||(process.argv[3]&&process.argv[3]!=='--already-imported')) throw Error('Usage: node scripts/raw-film.mjs config.json [--already-imported]');
  const cfg=schema.parse(JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,'')));
  if(cfg.folders.some(f=>!/^\w:[\\/]/.test(f))) throw Error('Expected absolute local folders');
  const {copyName,output,resolution,soundtrack,layers}=cfg;
  checkOutput(output,projectsRoot());
  const before=listProjects();
  if(before.some(p=>p.name.toLowerCase()===copyName.toLowerCase())||existsSync(join(projectsRoot(),copyName))) throw Error('Copy already exists');
  const {files,canSubmit}=await edit({folders:cfg.folders,day:cfg.day,limit:cfg.limit,action:'plan'});
  if(!canSubmit) throw Error('Need three usable sources');
  console.error(JSON.stringify({files}));
  stage='open';
  const first=await edit({action:'status'});
  if(first.state==='home') {
    if(!(await edit({action:'open'})).clicked) throw Error('Open not confirmed');
    await waitFor('empty',90000);
  } else if(first.state!=='empty') throw Error(`Studio state: ${first.state}. Start on the Studio home page or an empty Auto Edit screen`);
  stage='select';
  const selection=await selectOrImport(async request=>{
    stage=request.action;
    console.error(JSON.stringify({stage}));
    return edit(request);
  },files,process.argv[3]==='--already-imported',()=>waitFor('empty',240000));
  if(!selection.countVerified||selection.completed!==files.length) throw Error(`Selection unconfirmed: ${selection.count??'unknown'}`);
  stage='generate';
  if(!(await edit({action:'generate',expected:files.length})).clicked) throw Error('Generation not started');
  await waitFor('template-editor',600000);
  stage='verify draft';
  const added=listProjects().filter(p=>!before.some(b=>b.id===p.id));
  if(added.length!==1) throw Error('Expected one new registered project');
  const projectName=added[0].name;
  const draft=await edit({action:'inspect',projectName,files});
  if(!draft.sourcesMatch||!draft.selectionOrderMatch||!draft.mediaPresent||draft.fps!==30||!draft.music.some(m=>m.id===`autocut_bgm:${draft.template}`)) throw Error('Draft does not match the requested sources, order or template');
  console.error(JSON.stringify({projectName,template:draft.template,frames:draft.frames}));
  stage='close';
  const pid=studioProcess()?.pid;
  if(!pid) throw Error('Cannot identify editor process');
  if(!(await stopStudio()).ok) {
    // Closing a saved Auto Edit draft can return to the clip picker instead of home.
    for(let i=0;i<2;i++) {
      const current=await edit({action:'status'});
      if(current.state!=='selection'||current.count!==files.length||!current.done||studioProcess()?.pid!==pid) throw Error('Studio did not close; inspect the saved draft');
    }
    const saved=await edit({action:'inspect',projectName,files});
    if(!saved.sourcesMatch||!saved.selectionOrderMatch||!saved.mediaPresent||saved.template!==draft.template||saved.frames!==draft.frames||studioProcess()?.pid!==pid) throw Error('Draft or process changed after closing editor');
    if(!(await stopStudio({expectedPid:pid})).ok) throw Error('Studio did not close normally');
  }
  stage='export';
  const result=await edit({action:'safeExport',files,projectName,templateId:draft.template,copyName,output,resolution,soundtrack,layers});
  console.log(JSON.stringify(result));
  if(!result.ok) process.exitCode=1;
}
main().catch(e=>{console.error(JSON.stringify({ok:false,stage,error:e.message}));process.exitCode=1;});
