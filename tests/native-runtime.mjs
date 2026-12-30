// Run only on an already prepared, trusted private kit. No installation or GUI.
import {localFile} from './native-local.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const base=fileURLToPath(new URL('../',import.meta.url));
const file=name=>localFile(path.resolve(base,name));
const read=name=>JSON.parse(fs.readFileSync(file(name),'utf8'));
const report={activationAllowed:false,studioExportProven:false,offlineVerified:false};
let stage='environment';
try {
  assert(process.argv.length===3 && path.isAbsolute(process.argv[2]));
  assert(!process.env.NODE_PATH && !process.env.NODE_OPTIONS && (process.env.INSTA360_QUIET??'1')==='1');
  stage='dependencies';
  const lock=read('package-lock.json').packages;
  assert.deepEqual(lock[''].dependencies,read('package.json').dependencies);
  const packages=Object.keys(lock).filter(Boolean);
  assert(packages.length>0);
  const missing=[];
  for(const key of packages){
    assert(/^node_modules\/(?:[\w@.-]+\/)*[\w.-]+$/.test(key)&&!key.split('/').includes('..'));
    try {assert.equal(read(key+'/package.json').version,lock[key].version)}catch{missing.push(key)}
  }
  report.packageCount=packages.length;report.missingOrDifferent=missing;
  assert(!missing.length);
  stage='runtime';
  for(const name of ['src/server.mjs','src/native-gate.mjs','src/ocr.ps1','src/win32.ps1','tests/mcp-call.mjs','tests/native-kit.mjs'])file(name);
  const env={};
  for(const k of ['SystemRoot','PATH','PATHEXT','ComSpec','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k];
  env.INSTA360_QUIET='1';
  env.NODE_OPTIONS='--no-global-search-paths --import='+new URL('./native-local.mjs',import.meta.url).href;
  stage='fresh-stdio';
  const result=JSON.parse(execFileSync(process.execPath,[file('tests/native-kit.mjs'),'source',process.argv[2]],{cwd:base,env,timeout:105000,windowsHide:true,stdio:['ignore','pipe','pipe']}));
  assert(result.gate.activationAllowed===false && result.studioExportProven===false && result.verification.ok && result.verification.decodedFrames===40 && result.verification.media.hasAudio);
  report.verification=result.verification;report.gate=result.gate;report.offlineVerified=true;
}catch(e){report.failedStage=stage;report.reason=e.code??'failed';process.exitCode=1; if(process.env.KIT_DIAGNOSTICS==='1')console.error(e.stderr?.toString()??e.message)}
console.log(JSON.stringify(report,null,2));
