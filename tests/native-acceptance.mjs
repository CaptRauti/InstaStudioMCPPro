// Read-only rehearsal: node tests/native-acceptance.mjs <absolute StudioFork directory>
// Never treats a source decode as an export. No project open, start or GUI interaction.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {confirmDestination} from '../src/native-gate.mjs';
const root=process.argv[2];
assert(root && path.isAbsolute(root) && /^StudioFork-[\w-]+$/.test(path.basename(root)));
confirmDestination(root,root);
function children(dir) {
  confirmDestination(dir,dir);
  return fs.readdirSync(dir).map(name=>path.join(dir,name));
}
function call(tool,args) {
  const cli=fileURLToPath(new URL('./mcp-call.mjs',import.meta.url));
  return JSON.parse(execFileSync(process.execPath,[cli,tool,JSON.stringify(args)],{encoding:'utf8',timeout:120000,windowsHide:true}));
}
const projects=children(path.join(root,'TimelineProject',path.basename(root))).filter(x=>/\.insproj$/i.test(x));
assert.equal(projects.length,1);
const sidecars=children(path.join(root,'FootageProject')).map(d=>path.join(d,'footage_project.insprj'));
const output=path.join(root,'exports');
const check=()=>call('studio_project_check',{path:projects[0],scratch:{root,output,sidecars}});
const pre=check();
assert(pre.offlineChecksPassed && pre.snapshotRechecked && pre.nativePreflight?.activationAllowed===false);
const project=JSON.parse(fs.readFileSync(projects[0],'utf8'));
const frames=project.markTrimEnd-project.markTrimIn, fps=project.fps;
assert(Number.isSafeInteger(frames) && frames>0 && Number.isFinite(fps) && fps>0);
const expected={frames,fps,duration:frames/fps,requireAudio:true,maxAudioDeltaMs:Math.ceil(1000/fps),decode:true};
const clips=project.tracks.flatMap(t=>t.clips);
const file=clips.find(c=>/\.mp4$/i.test(c.url))?.url;
assert(file && children(path.join(root,'media')).some(f=>!path.relative(file,f)));
const stat=fs.lstatSync(file);
assert(stat.isFile() && stat.nlink===1);
const source=call('studio_verify_export',{file,requireAudio:true,decode:true,maxAudioDeltaMs:expected.maxAudioDeltaMs});
assert(source.ok && source.decodedFrames>0);
// Isolate frame-count failures from duration/rate errors in the project comparison.
const control={file,requireAudio:true,decode:true,maxAudioDeltaMs:expected.maxAudioDeltaMs};
const positive=call('studio_verify_export',{...control,frames:source.decodedFrames});
assert(positive.ok && positive.decodedFrames===source.decodedFrames);
const negative=call('studio_verify_export',{...control,frames:source.decodedFrames+1});
assert(negative.code==='OUTPUT_MISMATCH' && negative.failures.includes('frames'));
assert.deepEqual(check(),pre);
console.log(JSON.stringify({kind:'rehearsal-only',pre,expected,source,positive,negative,exported:false},null,2));
