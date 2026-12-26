import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';

import { fileURLToPath } from 'node:url';
const base=fileURLToPath(new URL('../',import.meta.url));
function check(name,ok,detail='') {
  console.log(`${ok?'PASS':'FAIL'} ${name}: ${detail}`);
  if(!ok) process.exitCode=1;
}
function run(cmd,args) {
  const r=spawnSync(cmd,args,{encoding:'utf8',timeout:30000,windowsHide:true,cwd:base});
  const registry=cmd===process.execPath;
  check(registry?'MCP registry':cmd,r.status===0,r.status===0?(registry?r.stdout.match(/\d+ unique tools documented/)?.[0]:r.stdout.split(/\r?\n/)[0]):r.error?.message??(r.stderr.trim()||r.stdout.trim()).slice(0,240));
}
check('Windows',process.platform==='win32',process.platform);
check('Node',Number(process.versions.node.split('.')[0])>=20,process.version);
for(const exe of ['ffmpeg','ffprobe']) run(exe,['-version']);
run('python',['-c','import cv2,numpy,sys; print(sys.version.split()[0],"OpenCV",cv2.__version__,"NumPy",numpy.__version__)']);
run(process.execPath,['--test','tests/registry-readme.test.mjs']);
try {
  const {projectsRoot}=await import('../src/pipeline.mjs');
  const {studioExe,resolveStudio}=await import('../src/studio-path.mjs');
  const exe=studioExe();
  check('Studio',exe && statSync(exe,{throwIfNoEntry:false})?.isFile(),resolveStudio().source);
  console.log('INFO diagnostics: log metadata and redacted excerpts; camera FOV validation needs an operator profile');
  const {discoverMovie}=await import('../src/movie-resources.mjs');
  const {resourceReport}=await import('../src/reliability.mjs');
  const root=process.env.INSTA360_TEMPLATE_ROOT||projectsRoot();
  const strict = process.argv.includes('--movie');
  const directory = statSync(root,{throwIfNoEntry:false})?.isDirectory();
  if (strict) check('Project directory',directory,'Studio or configured directory');
  else if (!directory) console.log('INFO No project directory yet. Create a Studio project or set INSTA360_TEMPLATE_ROOT.');
  const resources=await discoverMovie({root});
  for(const {role:key, count, status, next} of resourceReport(resources)) {
    console.log(`INFO ${key}: ${count} (${status}) ${next ?? ''}`);
    if(process.argv.includes('--paths')) console.log(resources[key]);
  }
  console.log('INFO unreadable projects:',resources.unreadable);
  if(strict && resources.models.length===1){
    const {network,weights}=resources.models[0];
    run('python',['-c','import cv2,sys; net=cv2.dnn.readNetFromCaffe(*sys.argv[1:]); assert not net.empty(); print("Caffe model loaded")',network,weights]);
  }
  if(strict) check('Automatic movie defaults', !resources.unreadable && resourceReport(resources).every(r=>r.count===1),'requires one candidate per role and no unreadable projects');
} catch(e) {check('Dependencies and resources',false,e.message);}
