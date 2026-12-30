// Offline only. No Studio launch, real profile writes, import or GUI calls.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {nativePreflight,confirmDestination,confirmNewVideo} from '../src/native-gate.mjs';
import {readPaths} from '../src/prefs.mjs';
const [mode,base,input]=process.argv.slice(2);
assert(['prepare','audit','source','control','inspect'].includes(mode));
function directory(d){assert(path.isAbsolute(d)&&!/^e:/i.test(d)&&!/[\r\n]/.test(d));return confirmDestination(d,d)}
function digest(f){const s=fs.lstatSync(f);assert(s.isFile()&&s.nlink===1&&!path.relative(f,fs.realpathSync.native(f)));return createHash('sha256').update(fs.readFileSync(f)).digest('hex')}
directory(base);
const root=mode==='prepare'?fs.mkdtempSync(path.join(base,'StudioKit-')):base;
assert(/^StudioKit-[a-zA-Z0-9_-]{6}$/.test(path.basename(root)));
const id=directory(root), at=(...parts)=>path.join(root,...parts);
const dirs={workspace_location:'TimelineProject',footage_project_location:'FootageProject',project_location:'Project',export_location:'exports',last_visit_dir:'media'};
const file=at('profile-model','startup.ini'), output=at('exports'), name='VID_20261119_132538_259.mp4', media=at('media',name);
const expectedHash='597ed0c2d7c864848e45993e89905de7246f230e1c671a885d29dec38af8c7cd';
const config=['[preference]',...Object.entries(dirs).map(([k,v])=>`${k}=${at(v).replaceAll('\\','/')}`),''].join('\n');
if(mode==='prepare'){
  assert(path.isAbsolute(input)&&path.basename(input)===name);
  const sha=digest(input);assert.equal(sha,expectedHash);
  for(const d of ['profile-model','controls',...Object.values(dirs)])fs.mkdirSync(at(d));
  fs.copyFileSync(input,media,fs.constants.COPYFILE_EXCL);assert.equal(digest(media),sha);
  fs.writeFileSync(file,config,{flag:'wx'});fs.writeFileSync(at('source.sha256'),sha,{flag:'wx'});
}
for(const d of ['profile-model','controls',...Object.values(dirs)])directory(at(d));
digest(file);digest(at('source.sha256'));assert.equal(fs.readFileSync(file,'utf8'),config);
const sha=digest(media);assert.equal(sha,expectedHash);assert.equal(fs.readFileSync(at('source.sha256'),'utf8'),sha);
const saved=readPaths({file});for(const [k,v] of Object.entries(dirs))assert.equal(path.relative(at(v),saved.paths[k]),'');
const gate=nativePreflight({root,output,saved,library:[]});assert.equal(gate.activationAllowed,false);
const result={root,mode,gate,sha,studioExportProven:false};
if(mode!=='inspect')confirmNewVideo(output,'Trial.mp4','Trial.mp4');
if(['control','inspect','source'].includes(mode)){
  const source=mode==='source', video=source?media:at(mode==='control'?'controls':'exports','Trial.mp4');
  const before=digest(video);if(!source)assert.notEqual(before,sha,'Source copy is not an export');
  const fps=source?30000/1001:30;
  const args={file:video,frames:40,fps,duration:40/fps,requireAudio:true,maxAudioDeltaMs:34,decode:true,...(source?{}:{width:1920,height:1080})};
  const cli=fileURLToPath(new URL('./mcp-call.mjs',import.meta.url));
  const reply=JSON.parse(execFileSync(process.execPath,[cli,'studio_verify_export',JSON.stringify(args)],{encoding:'utf8',timeout:90000,windowsHide:true}));
  assert.equal(digest(video),before);result.verification=reply;result.videoSha256=before;
  if(!reply.ok||reply.decodedFrames!==40||!reply.media?.hasAudio||Math.abs(reply.media.duration-40/fps)>1/fps)process.exitCode=1;
}
assert.equal(directory(root),id);console.log(JSON.stringify(result,null,2));
