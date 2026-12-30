// Offline only. Compare snapshots of closed scratch projects, never a live SQLite connection.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {confirmDestination} from '../src/native-gate.mjs';
import {inventory} from './native-occupancy.mjs';
const ident=s=>`${s.dev}:${s.ino}:${s.birthtimeNs}`;
const valid=s=>s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=64000000n;
function observe(dir){
  const folder=confirmDestination(dir,dir), names=fs.readdirSync(dir);
  if(!names.length)return {folder,file:null};
  if(names.length!==1||names[0]!=='deeptrack.db')throw Error('Unexpected files or SQLite sidecars');
  const file=path.join(dir,names[0]),stat=()=>fs.lstatSync(file,{bigint:true});
  const s=stat();if(!valid(s))throw Error('Unsafe or empty database');
  const fd=fs.openSync(file,'r');
  try{
    const check=t=>{if(!valid(t)||ident(t)!==ident(s)||s.size!==t.size||s.mtimeNs!==t.mtimeNs||s.ctimeNs!==t.ctimeNs)throw Error('Database changed during snapshot')};
    check(fs.fstatSync(fd,{bigint:true}));
    const data=fs.readFileSync(fd);
    check(fs.fstatSync(fd,{bigint:true}));check(stat());confirmDestination(dir,dir,folder);
    if(data.length!==Number(s.size)||!data.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))||fs.readdirSync(dir).length!==1)throw Error('Incomplete snapshot');
    return {folder,file:ident(s),sha256:createHash('sha256').update(data).digest('hex')};
  }finally{fs.closeSync(fd)}
}
export function snapshot(root){
  if(!/^StudioKit-[a-zA-Z0-9_-]{6}$/.test(path.basename(root))||/^e:/i.test(root))throw Error('Use an offline kit only');
  const base=confirmDestination(root,root),entries={};
  const {summary}=inventory(root,path.join(root,'profile-model','nle'),(k,d,media)=>{
    if(entries[k]||typeof media!=='string'||!media)throw Error('Ambiguous pair');
    entries[k]={source:createHash('sha256').update(media).digest('hex'),...observe(d)};
  });
  if(summary.skipped||!Object.keys(entries).length)throw Error('Incomplete project coverage');
  confirmDestination(root,root,base);
  return {base,entries,activationAllowed:false};
}
export function delta(a,b){
  const keys=Object.keys(b.entries);
  if(a.base!==b.base||Object.keys(a.entries).length!==keys.length)throw Error('Scope changed');
  return {activationAllowed:false,changes:keys.map(pair=>{
    const x=a.entries[pair],y=b.entries[pair];
    if(!x||x.source!==y.source||x.folder!==y.folder)throw Error('Project, clip, media path or folder changed');
    const state=x.file!==y.file?(x.file===null?'created':y.file===null?'removed':'replaced'):y.file===null?'still-empty':x.sha256===y.sha256?'unchanged':'modified';
    return {pair,state};
  })};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const now=snapshot(process.argv[2]);
  console.log(JSON.stringify(process.argv[3]==='compare'?delta(JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'')),now):now));
  process.exitCode=1;
}
