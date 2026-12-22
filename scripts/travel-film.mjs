// Usage: node scripts/travel-film.mjs config.json (Studio closed).
// studio_auto_movie options plus a new project directory (output), film MP4 and resolution.
import {readFileSync,existsSync} from 'node:fs';
import {basename,resolve,dirname} from 'node:path';
import {z} from 'zod';
import {autoMovie,movieSchema} from '../src/auto-movie.mjs';
import {listProjects,projectsRoot,openProjectAt} from '../src/pipeline.mjs';
import {requireClosed} from '../src/safe-save.mjs';
import {checkOutput} from '../src/safe-stage.mjs';
import {exportEditor} from '../src/safe-export.mjs';
const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
let stage='preflight';
async function main(){
  if(!process.argv[2]||process.argv.length>4||(process.argv.length===4&&process.argv[3]!=='--check')) throw Error('Usage: node scripts/travel-film.mjs config.json [--check]');
  const preview=process.argv[3]==='--check';
  const {film,resolution,...cfg}=movieSchema.extend({output:movieSchema.shape.output.unwrap(),film:z.string(),resolution:z.enum(['1080p','4K'])}).parse(read(process.argv[2]));
  const name=basename(cfg.output),key=s=>resolve(s).toLowerCase();
  checkOutput(film,projectsRoot());
  const matches=id=>listProjects().filter(p=>p.name.toLowerCase()===name.toLowerCase()||p.id.toLowerCase()===id||key(p.projectPath)===key(cfg.output));
  if(!/^[A-Za-z]{4,16}$/.test(name)||existsSync(cfg.output)||matches().length) throw Error('Use a new project directory with a unique 4-16 letter name');
  if(preview) delete cfg.output;
  else requireClosed();
  stage='analysis';
  const {draft,frames,timeline}=await autoMovie(cfg);
  if(preview){
    if(draft||timeline.length!==cfg.count||timeline.reduce((sum,s)=>sum+s.frames,0)!==frames) throw Error('Unexpected preview timeline');
    console.log(JSON.stringify({ok:true,preview:true,studioVerified:false,frames,resolution,shots:timeline.map(s=>({source:basename(s.file),start:s.start,frames:s.frames}))}));
    return;
  }
  console.error(JSON.stringify({draft,frames,shots:timeline.length}));
  const id=read(draft).id.toLowerCase();
  function check(registered=true){
    const p=read(draft),rows=matches(id),clips=p.tracks.filter(t=>t.type===0).flatMap(t=>t.clips);
    if(p.name!==name||p.id.toLowerCase()!==id||key(dirname(draft))!==key(cfg.output)||key(p.projectPath)!==key(cfg.output)||p.fps!==30||p.frames!==frames||p.markTrimIn!==0||p.markTrimEnd!==frames||clips.length!==timeline.length||clips.some((c,i)=>c.state||key(c.url)!==key(timeline[i].file)||!existsSync(c.url))) throw Error('Unexpected project or source change');
    if(registered ? rows.length!==1||rows[0].id.toLowerCase()!==id||rows[0].name!==name||key(rows[0].projectPath)!==key(cfg.output) : rows.length) throw Error('Registration mismatch');
  }
  stage='open';
  requireClosed();check(false);
  const opened=await openProjectAt(draft);
  if(!opened.ok) throw Error(opened.error);
  stage='render';
  const result=await exportEditor({copyName:name,project:draft,frames,output:film,resolution,check});
  console.log(JSON.stringify(result));
  if(!result.ok) process.exitCode=1;
}
main().catch(e=>{console.error(JSON.stringify({ok:false,stage,error:e.message}));process.exitCode=1;});
